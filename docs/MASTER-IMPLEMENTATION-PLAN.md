# Мастер-план внедрения функционала Гриши (W1–W8)

> **Основание:** [docs/ADOPTION-ALGORITHM.md](ADOPTION-ALGORITHM.md), [docs/IMPLEMENTATION-BACKLOG.md](IMPLEMENTATION-BACKLOG.md), [docs/COMPETITOR-ADOPTION.md](COMPETITOR-ADOPTION.md).
> **Дата:** 2026-12-25.
> **Объём:** 29 U-семейств, 230 SP, 8 волн, 69 исходных ID конкурентов.
> **Статус:** исполняемый план. Код по этому документу ещё не менялся; документ фиксирует все решения, типы, таблицы, маршруты, события, бизнес-правила, тесты и откаты, чтобы при реализации не требовалось додумывать архитектуру.
> **Главный принцип:** сначала безопасность и измеримость, потом контекст/качество, потом продуктовая автоматизация и экосистема. Ни один пункт не включает новое автономное исполнение в обход sandbox → execpolicy → approval → budget → audit.

---

## 0. Как читать и исполнять этот план

1. **Волна (W1–W8)** — релизный контейнер ёмкостью ≤40 SP. Внутри волны пункты можно делать параллельно только при отсутствии общей миграции/конфликта файлов.
2. **U-семейство** — единица функционала. У каждого есть:
   - цель и business rules;
   - типы/данные/миграции;
   - API/события;
   - карта файлов и функций;
   - алгоритмы/формулы;
   - тесты и acceptance;
   - feature flag, метрики и rollback.
3. **Definition of Done пункта:** код + миграция + API/события + unit/integration/security/e2e + feature flag + audit + документация + измеренный результат. Без любого пункта статус остаётся `in_progress`.
4. **Порядок реализации:** W1 → W2 → W3 → W4 → W5 → W6 → W7 → W8. Внутри волны — по указанному порядку; security gates W1 нельзя обходить.
5. **Если реальность расходится с планом:** остановиться, зафиксировать отклонение в `docs/IMPLEMENTATION-BACKLOG.md`, обновить этот план и провести audit-цикл. Не «додумывать» на ходу.
6. **Единый язык кода:** TypeScript ESM, Node ≥22, `better-sqlite3`, Hono, Zod, `node:test`/`tsx`, Playwright, ванильный PWA. Никаких новых Python/Rust/Go-рантаймов в основном контуре.
7. **Единый формат ответа API:** существующий `{ ok: true, ... }`; ошибки — `AppError(code,status,details)` и `appErrorResponse`. Все новые маршруты проходят `requireAppSession` + `requireAppCapability` + tenant/user scoping.
8. **Единый формат событий:** `@griha/protocol` (см. §1.5), `seq` монотонный, durable/transient разделены, payload не содержит секретов и сырых секретных значений.

---

# Часть I. Общая архитектура и сквозные контракты

## 1.1. Текущая карта кода (что уже есть)

| Слой | Ключевые файлы/символы | Назначение |
|---|---|---|
| Доменные типы/политики | `packages/secretary-core/src/index.ts`, `context-policy.ts`, `memory-rules.ts`, `actionHash` | Роли, capabilities, комнаты, approvals, context/tool-output политики |
| SQLite-хранилище | `packages/secretary-data/src/store.ts` (`SCHEMA_SQL`, `ensureColumn`, `schema_meta`-миграции), `repositories.ts` | Единая БД, таблицы, миграции, lease/очереди, audit, usage |
| Turn worker | `apps/api/src/app/turns/worker.ts` (`TurnWorker`, `tick`, `processToolBatch`, `executeTurn`, `executeTool`, `executeCliTool`) | Очередь turn'ов, approval, tools, workflows, provider-вызовы |
| Сборка контекста | `apps/api/src/app/turns/context-builder.ts` (`buildDialogueContext:243`, `maybeSummarizeDialogue:596`, `historyMessages:184`, `staticSystemPrompt:158`) | System prompt, история, память, skills, tool packs, cache-layout |
| Провайдеры/usage | `apps/api/src/app/turns/provider-call.ts` (`runProviderCall:131`), `token-efficiency.ts`, `packages/providers/src` | Модели, лимиты, стоимость, cache-метрики, маршрутизация |
| CLI-tools | `packages/cli-tools/src/{types,executor,service,manifest}.ts` | Установка/реестр/исполнение CLI, approval, env, timeouts |
| Skills | `packages/skills/src/{types,parse,discover,format,policy,trust,importer}.ts` | Каталог навыков, доверие, импорт, форматирование |
| Workflows | `packages/workflows/src/index.ts`, `apps/api/src/routes/app/workflows.ts`, `store.ts` (`workflow_*`) | Workflow runs/steps/signals/schedules |
| Approvals/security | `apps/api/src/routes/app/approvals.ts`, `security.ts`, `apps/api/src/app/security/{prompt-guard,data-boundary}.ts` | Approvals, audit, capability, prompt guard |
| Sync/PWA | `packages/client-runtime/src/sync-client.ts`, `apps/api/src/routes/app/sync.ts`, `apps/secretary/src/app.ts` | SSE/команды/клиентский sync, PWA UI |
| Voice | `apps/api/src/app/voice/live/*`, `apps/secretary/src/voice/*`, `public/live-pcm-worklet.js` | Live voice v2: WS, PCM, VAD, TTS, barge-in |
| Observability | `packages/observability/src`, `apps/api/src/app/observability/*` | JSONL-события/трейсы/redaction |

**Уже реализованы ранее:** token efficiency (`BH-01..05`), live voice v2 (`VC-01..05` частично). В U09/U10/U11/U21 входит только residual; не переписывать базовое без причины.

## 1.2. Целевые пакеты и границы зависимостей

Добавляем 4 обязательных пакета и 1 опциональный:

| Пакет | Зависимости | Ответственность | Не делает |
|---|---|---|---|
| `packages/policy` (`@griha/policy`) | `zod`, `yaml`, `@griha/secretary-core` | Чистые типы/валидаторы `ExecPolicy`, детерминированные security analyzers, risk scoring, SSRF/URL policy, redaction patterns | Не обращается к БД/сети/процессам |
| `packages/runtime` (`@griha/runtime`) | `@griha/policy`, `node:child_process`, `node:fs` | `SandboxPolicy`, `SandboxBackend` (bwrap/seatbelt/container/host), `RuntimeManager`, lifecycle/violations/limits | Не хранит tenant-состояние; состояние хранит API/store |
| `packages/workspace` (`@griha/workspace`) | `node:child_process` (git), `node:fs`, `@griha/secretary-core` | Shadow-git checkpoints, restore transactions, repo map, read-only pins, git worktree task isolation | Не знает о LLM/провайдерах/UI |
| `packages/protocol` (`@griha/protocol`) | `zod`, `@griha/secretary-core` | Версионированные события/seq cursor, JSON-RPC схемы app-server/ACP, webhook/automation envelopes, typed metrics | Не выполняет I/O |
| `packages/connectors` (опционально, W7) | `@griha/protocol`, `@griha/secretary-core` | Интерфейсы channel adapter, нормализация входящих/исходящих, thread/sender policy | Не содержит секретов; HTTP-клиент передаётся из API |

**Зависимости (DAG):**
```
secretary-core
  ├─ policy ── runtime ── workspace
  ├─ protocol ── connectors (W7)
  └─ skills / workflows / providers
apps/api ── все перечисленные + secretary-data + observability
apps/secretary ── client-runtime + protocol (только browser-safe types)
```
Циклы запрещены. `policy/runtime/workspace/protocol` не импортируют `apps/api` и `secretary-data`.

## 1.3. Кодинг-стандарты и правила интеграции

- **ESM/NodeNext:** импорты с `.js`; strict TypeScript; никаких `any` в публичных контрактах (только `unknown` + Zod).
- **Чистые функции** — в `packages/secretary-core`, `packages/policy`, `packages/protocol`; их легко тестировать без БД.
- **Zod** — на всех HTTP/JSON-RPC/файловых границах ввода; внутри доверенные типы из `@griha/secretary-core`.
- **SQLite:** только синхронный `better-sqlite3`; никаких ORM; транзакции через `this.db.transaction`; все идентификаторы — `crypto.randomUUID()` или префикс `prefix_...`; временные метки — ISO строки.
- **Ошибки:** коды snake_case (`sandbox_denied`, `execpolicy_forbidden`, `automation_budget_exceeded`), без утечки путей/секретов; детали только в `details` с redaction.
- **Секреты:** никогда не попадают в event payload/log/audit/ошибки; в `secretRef`/`secret:NAME`; при spawn — только через `LookupSecret`/`AppSecretVault` в момент исполнения.
- **Фоновые операции:** только через durable queue (`turns`/`background_jobs`/`automation_runs`), с lease/heartbeat/idempotency; никаких «вечных» `setInterval` без `unref`.
- **PWA:** ванильный TS + `render()`/DOM-обновления; новые экраны — в `apps/secretary/src/screens/*`, события — в `events/*`, API-типы — в `types.ts`; SW cache версия поднимается при изменении shell.
- **Тесты:** `node:test` + `tsx` для unit/API; Playwright — для PWA/мобильного; security tests — отдельные файлы; evals — `evals/`/`scripts/eval.ts`; тесты не должны зависеть от реального времени/сети.

## 1.4. Глобальные данные и миграции

### 1.4.1. Правила миграций
- Новые таблицы добавляются в `SCHEMA_SQL` в `packages/secretary-data/src/store.ts` (рядом с `background_jobs`/существующими таблицами) и регистрируются `CREATE TABLE IF NOT EXISTS` + индексы.
- Изменения существующих таблиц — через `ensureColumn(table, column, ddl)` в конструкторе store (как `provider_usage`/`app_approvals`), не через `ALTER` в рантайме.
- Одноразовые преобразования — через `schema_meta` маркеры `migration.w1_runtime_v1`, `migration.w2_checkpoints_v1`, ... с идемпотентным транзакционным выполнением и записью `done`.
- Все новые таблицы с tenant-данными обязательно имеют `tenant_id` и индекс по `(tenant_id, ...)`; пользовательские — `user_id`; комнатные — `conversation_id`/`room_id`.
- Retention: каждая новая таблица с временными данными (checkpoints/violations/evals/automation runs/hook invocations) добавляется в `cleanupRetention` с отдельным env-лимитом и безопасным удалением файлов/артефактов.
- Rollback миграции: DDL только additive (new table/column); код читает новые таблицы за feature flag; откат кода не удаляет данные; удаление — только отдельной административной командой после двух релизов.

### 1.4.2. Каталог новых таблиц (сводно; детали — в разделах волн)

| Группа | Таблицы | Волна |
|---|---|---|
| Runtime/sandbox | `runtime_profiles`, `runtime_instances`, `sandbox_violations` | W1 |
| Policy | `exec_policy_sets`, `exec_policy_evaluations` | W1 |
| Cache/usage | `provider_usage` новые колонки `cache_read_tokens`, `cache_write_tokens`, `cache_policy_version` | W1 |
| Checkpoints/workspace | `workspace_checkpoints`, `workspace_restores`, `workspace_verify_configs`, `workspace_repo_maps`, `workspace_context_pins` | W2/W3 |
| Plans/agents | `plan_artifacts`, `agent_profiles` | W2 |
| Evals | `eval_runs`, `eval_results` | W2 |
| Compaction | `context_compactions` | W3 |
| Queue/events | `turns` + `background_jobs` (расширение колонок, без дублирующей очереди; U02), `sync_client_cursors` | W2/W3 |
| Hooks | `hook_definitions`, `hook_invocations` | W4 |
| Automations/Goals | `automations`, `automation_runs`, `automation_steps`, `automation_webhook_keys`, `automation_kv`, `goals`, `goal_steps` | W4 |
| Plugins/permissions | `plugins`, `plugin_settings`, `permission_profiles`, `tool_permission_rules`, `guardian_reviews` | W5 |
| URL | `url_fetch_cache` | W6 |
| ACP/remote | `acp_backends`, `acp_sessions`, `remote_executors` | W6 |
| Subagents/teams | `subagent_runs`, `agent_teams`, `team_tasks`, `agent_mailbox` | W6 |
| Connectors | `connector_threads`, `connector_webhook_events`, `connector_sender_rules` | W7 |
| Episodic memory | `episodic_memories`, `episodic_memory_fts`, `memory_consolidation_runs`, `memory_citations` | W7 |
| Worktree/watch/QA | `workspace_tasks`, `watch_rules`, `qa_runs` | W8 |

### 1.4.3. Capabilities (новые)
Добавить в `packages/secretary-core/src/index.ts` (рядом с существующими capability-константами/`ROLE_CAPABILITIES`) и использовать в `requireAppCapability`:
`runtime.manage`, `policy.manage`, `workspace.checkpoint`, `workspace.manage`, `plan.approve`, `evals.run`, `hooks.manage`, `automation.manage`, `goal.manage`, `plugins.manage`, `permissions.manage`, `acp.manage`, `connectors.manage`, `memory.consolidate`, `kanban.manage`, `watch.manage`, `qa.run`.
Правило: owner получает всё; admin — всё, кроме destructive `policy.manage`/`permissions.manage`/`plugin install` по умолчанию; employee — только свои ресурсы; viewer — read-only. Capability всегда проверяется на сервере, независимо от PWA.

## 1.5. Протокол событий, очередей и replay

### 1.5.1. Типы `@griha/protocol`
```ts
type EventKind =
  | "turn.queued" | "turn.started" | "turn.finished"
  | "message.created" | "message.delta" | "message.completed"
  | "tool.started" | "tool.finished" | "approval.requested" | "approval.resolved"
  | "plan.created" | "plan.approved" | "checkpoint.created" | "checkpoint.restored"
  | "context.compacted" | "automation.run.started" | "automation.run.finished"
  | "goal.updated" | "subagent.started" | "subagent.finished"
  | "hook.invoked" | "sandbox.violation" | "plugin.crash";

interface EventEnvelope<T = unknown> {
  version: 1;
  eventId: string;
  seq: number;                 // contiguous per conversation/session
  kind: EventKind;
  durable: boolean;            // transient progress не входит в replay cursor
  tenantId?: string;           // не отдаётся клиенту чужого tenant
  conversationId?: string;
  turnId?: string;
  messageId?: string;
  payload: T;
  createdAt: string;
}
interface SyncCursor {
  lastContiguousSeq: number;
  seen: Record<string, true>;  // short-lived dedupe by eventId
  gapSince?: string;           // ISO time; после таймаута — resync snapshot
}
```
**Правила:**
- Сервер хранит durable события в `conversation_events`/`turn_events` с `seq`; transient `message.delta` передаётся live и **не сдвигает** cursor.
- `sync.ts` SSE сохраняет `id: seq`, `Last-Event-ID`; добавляет `X-Griha-Durable: 1`; при `afterSeq` отдаёт только durable; payload не содержит секретов.
- Клиент `packages/client-runtime/src/sync-client.ts` хранит cursor по conversationId в памяти + `localStorage` (только seq/eventId, без контента), применяет только `lastContiguousSeq+1`, буферизует ранние seq, при gap >2s запрашивает snapshot и заменяет локальный state.
- `onTurnEvent`/`onConversationEvent` подписки не заменяются; новые события добавляются в тех же транзакциях, что и изменения состояния.

### 1.5.2. Durable run queue (U02)
- `turns` остаётся источником turn'ов, `background_jobs` — источником фоновых работ (workflow/automation/goal/subagent/eval); отдельная дублирующая таблица очереди не вводится. `RunQueue` — абстракция admission/ack/lease/backpressure поверх обеих таблиц. См. U02.
- Все API, создающие длительную работу, возвращают `202` с `{ok:true, runId, queuePosition, acceptedAt, idempotent}`.
- Admission: `maxPendingPerSession` (по умолчанию 32) и `maxPendingGlobal` (env); при превышении — `429 queue_full` + `Retry-After`.
- Lease: `leaseOwner`, `leaseUntil`, heartbeat; при рестарте `running` с истёкшим lease → `queued`/`retry`, а `queued` остаются; idempotency key сохраняется.
- Backoff: `delay = min(300_000, baseMs * 2^attempt)`; `attempt >= maxAttempts` → `failed` + audit.

## 1.6. Математические контракты и оптимизация

### 1.6.1. Security/risk scoring
Для действия/команды агрегируем признаки `p_j` (вероятность/серьёзность) с весами `w_j`:
```
risk = clamp(0, 1, 1 - Π_j (1 - p_j * w_j))
```
`p_j` ∈ [0,1] — severity pattern/analyzer (например, `rm -rf` = 0.9, `curl|sh` = 0.95, network+exec = 0.8, unknown executable = 0.35); `w_j` ∈ [0,1] — вес категории (destructive 1.0, network 0.7, credential 0.8, inject 0.8). Итоговое решение:
```
decision = strictest(policyDecision, analyzerDecision) // forbidden > prompt > allow
if decision == forbidden -> reject
if decision == allow && risk >= 0.55 -> prompt
if decision == prompt -> approval
```
Guardian auto-approve разрешён только если `decision == allow`, `risk <= autoThreshold` (default 0.25), нет `HIGH/UNKNOWN`, `confidence >= 0.8`, и включён `GRIHA_GUARDIAN_MODE=enforce`; во всех остальных случаях — человек. Guardian never widens policy.

### 1.6.2. Budget reservation
```
estimateCost = inputTokens * inputPrice + maxOutput * outputPrice + toolBudgetReserve
reserve = ceil(estimateCost * (1 + safetyMargin)) // safetyMargin default 0.15
if reserve > remainingBudget(user/run) -> ProviderLimitError / automation_budget_exceeded
```
После вызова: `actualCost` из usage; `release = reserve - actualCost`; всё пишется в `provider_usage` + `budget_reservations` (existing) + audit. Для guardian/memory/automation — отдельные scope-лимиты, чтобы они не съедали основной бюджет незаметно.

### 1.6.3. Compaction
Текущие константы: `agentRatioThreshold=0.5`, `gatewayRatioThreshold=0.85`, `cooldownMs=60s`, `minTurns=4` (`context-policy.ts`). В U09 добавляем:
```
soft trigger: used / budget >= 0.50 (или pending messages > 12)
hard trigger: used / budget >= 0.85 или ContextLengthExceeded
target: <= 0.20 * context_window (не меньше reserve на system/tools/recent)
keep recent: последние 20% токенов / не более 20 сообщений
```
Перед summary сохраняем `pre_compaction_tokens`; при ошибке summary — lossless extractive fallback; summary никогда не заменяет system/tool schemas.

### 1.6.4. Memory ranking
```
recency = exp(-ageDays / 30)
rank = log1p(usageCount) * recency * (0.5 + importance/10) * confidence
```
`usageCount` инкрементируется при цитировании; `importance` 0..10; `confidence` 0..1. FTS5-поиск — кандидаты, rank — tie-breaker/переранжирование; никаких embeddings (сохраняем ограничение проекта).

### 1.6.5. Repo map ranking
```
score(file) = 0.35*chatWeight + 0.25*mentionWeight + 0.20*pathAffinity + 0.20*pagerankNorm
```
Жадный отбор по score до `map_tokens`; `chatWeight` — файлы, явно упомянутые/активные; `mentionWeight` — идентификаторы из сообщения; `pathAffinity` — близость пути; `pagerankNorm` — нормализованный граф импортов/ссылок. Кэш инвалидируется по mtime/hash.

### 1.6.6. Прогнозы
Прогнозы и caps берутся из `ADOPTION-ALGORITHM.md` (Qcap 12%, Ccap 30%, Scap 75%, Vcap 35%) и не пересчитываются вручную в коде. Реализация измеряет фактические KPI и сравнивает с ними; отклонение >30% → пересчёт/аудит.

## 1.7. Сквозная модель безопасности и выполнения

**Порядок проверки любого действия (обязателен для tools, CLI, host, MCP, hooks, automations):**
1. Аутентификация/сессия (`requireAppSession`), capability, tenant/user/room access.
2. Allowlist инструмента/режима (`isToolAllowedForUser`, skill/assignment/capability, per-turn/stable pack).
3. Sandbox eligibility: если действие пишет/исполняет — runtime profile/backend; без sandbox в `enforce` — отказ (кроме явно разрешённых read-only).
4. Детерминированная execpolicy/security analyzer (U04): `forbidden` → отказ; `prompt` → approval; `allow` → далее.
5. Hooks `PreToolUse` (U06/W4): могут только сузить (`allow`→`ask`/`forbidden`), не расширить; timeout/failure → fail-closed для HIGH.
6. Approval policy (manual/strict/auto_safe/smart/guardian): approve/reject; `actionHash` включает tool+args+sandbox/profile+policyVersion; одноразовое consumption.
7. Budget reservation: пользователь/run/automation/guardian/memory.
8. Исполнение в runtime/sandbox с лимитами; отмена по `AbortSignal`; процесс-группа убивается.
9. Audit + durable event + metrics; результат проходит sanitize/redaction; в контекст — только ограниченный результат.

**Инварианты:**
- Модель не видит секретов и не может сама выбрать `host`-режим/расширить allowlist.
- Hooks/plugins/subagents/guardian не могут обойти `forbidden`/capability/tenant scope.
- Plugin worker thread — изоляция сбоев, **не security sandbox**; опасные плагины исполняются только через runtime/sandbox/approval.
- Любой внешний ввод (webhook, URL, group message, MCP result, skill body) считается untrusted data и оборачивается/сканируется (`wrapExternalContent`, `scanForInjection`).
- Все новые таблицы/запросы tenant-scoped; cross-tenant доступ — тест-кейс в каждом API.

## 1.8. Stage 0: baseline и измеримость (до W1, 3–5 SP)

**Задачи:**
1. `scripts/benchmark.ts` / `evals/bench-cases/*.jsonl`: 100–150 обезличенных сценариев (reasoning, Russian tone/wit, instructions, tools, rooms, memory, safety) с метаданными `id/category/model/mode`.
2. `evals/baseline/2026-12-25.json`: текущие `task success`, `cache hit`, `uncached tokens`, `cost/turn`, `p95 latency`, `approval time`, `recovery time`, `security/incidents`.
3. Feature flags по умолчанию выключены/теневые: `GRIHA_SANDBOX_MODE`, `GRIHA_EXECPOLICY_MODE`, `GRIHA_GUARDIAN_MODE`, `GRIHA_AUTOMATION_ENABLED`, `GRIHA_PROGRESSIVE_SKILLS`, `GRIHA_PLAN_MODE`, `GRIHA_ACP_ENABLED`, `GRIHA_MEMORY_CONSOLIDATION`, `GRIHA_KANBAN_ENABLED`, `GRIHA_WATCH_ENABLED`, `GRIHA_QA_RUNNER_ENABLED`.
4. Проверить, что текущие команды `npm run build/typecheck/lint/test` и Playwright e2e зелёные; сохранить baseline в отчёт.
5. Зафиксировать владельца риска (owner) и процесс release-gate в `docs/IMPLEMENTATION-BACKLOG.md`.

**Acceptance Stage 0:** без изменения пользовательского поведения созданы baseline-файл, план тестов, реестр флагов; все новые функции можно включить/выключить независимо.

---

# Часть II. Детальные работы по волнам

## W1 — Security foundation (39 SP)

### U03 — Native sandbox + runtime isolation (21 SP, P=3.19, gate G1)

**Цель:** новое автономное исполнение CLI/host/MCP/plugin не запускается на хосте без изоляции; старые инструменты переводятся на runtime постепенно, без регресса.

**Business rules:**
- По умолчанию новый запуск — `workspace_write` + `network=deny` + credential-deny + лимиты.
- `read_only` запрещает любые записи в workspace; `host` — только явный owner-флаг `GRIHA_SANDBOX_ALLOW_HOST=1` и audit.
- Процесс не видит чужие workspace/tenant-каталоги; `HOME`/`TMPDIR` — отдельные per-runtime каталоги (как уже делает `buildCliEnv`).
- Любой timeout/abort убивает всю process group; контейнер/runtime освобождается.
- Нарушения (попытка записи вне разрешённых путей, сети, чтения credential) фиксируются в `sandbox_violations` + audit; при `enforce` действие завершается ошибкой `sandbox_denied`.

**Данные/типы (`@griha/runtime`, `@griha/secretary-core`):**
```ts
type SandboxMode = "read_only" | "workspace_write" | "host";
type NetworkMode = "deny" | "allowlist";
interface SandboxPolicy {
  version: 1;
  mode: SandboxMode;
  workspaceRoots: string[];
  writablePaths?: string[];
  readOnlyPaths?: string[];
  network: { mode: NetworkMode; allowHosts?: string[] };
  credentialDenyPaths: string[];
  limits: { wallMs: number; cpuMs?: number; memoryMb: number; pids: number; fileBytes: number };
  envAllowlist: string[];
}
type SandboxBackend = "bwrap" | "seatbelt" | "container" | "host";
interface RuntimeInstance {
  id: string; tenantId: string; userId: string;
  conversationId?: string; workspaceId?: string; profileId: string;
  backend: SandboxBackend; status: "creating"|"ready"|"busy"|"released"|"failed";
  workDir: string; containerId?: string; createdAt: string; lastUsedAt: string; releasedAt?: string;
}
```
**Таблицы (миграция `migration.w1_runtime_v1`):**
```sql
CREATE TABLE IF NOT EXISTS runtime_profiles (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL,
  backend TEXT NOT NULL, policy_json TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_runtime_profiles_tenant ON runtime_profiles(tenant_id, name);
CREATE TABLE IF NOT EXISTS runtime_instances (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL,
  conversation_id TEXT, workspace_id TEXT, profile_id TEXT NOT NULL,
  backend TEXT NOT NULL, status TEXT NOT NULL, work_dir TEXT NOT NULL,
  container_id TEXT, pid INTEGER, error TEXT, created_at TEXT NOT NULL,
  last_used_at TEXT NOT NULL, released_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_runtime_instances_scope ON runtime_instances(tenant_id, user_id, status);
CREATE TABLE IF NOT EXISTS sandbox_violations (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, runtime_id TEXT NOT NULL,
  kind TEXT NOT NULL, path TEXT, detail_json TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sandbox_violations_runtime ON sandbox_violations(runtime_id, created_at);
```
**Файлы/реализация:**
- Новый `packages/runtime/src/policy.ts` — `SandboxPolicySchema` (Zod), defaults, `validatePolicy`, `resolvePolicyForTool`.
- `packages/runtime/src/backend.ts` — интерфейс `SandboxBackendAdapter`:
  `probe(): Promise<{available:boolean; version?:string}>`, `create(ctx)`, `exec(ctx, command)`, `release(instance)`, `collectViolations(instance)`.
- `packages/runtime/src/backends/bwrap.ts` — Linux: аргументы `bwrap` (без `shell:true`), root read-only bind системных каталогов, bind workspace, `--proc/--dev/--tmpfs`, `--unshare-net` при deny, `--die-with-parent`, uid/gid; отсутствие bwrap → fallback container, затем `host` только при allow.
- `packages/runtime/src/backends/seatbelt.ts` — macOS: генерация SBPL-профиля (deny default; allow read системных/read-only; allow write workspace/tmp; network deny/allowlist; deny credential paths), запуск `sandbox-exec -p <profile>`; если `sandbox-exec` недоступен — container/ошибка.
- `packages/runtime/src/backends/container.ts` — Docker/Podman: `--rm --network none|bridge`, `--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges`, `--pids-limit`, `--memory`, `--cpus`, `-v workspace:/workspace`, user, `--runtime=runsc` при `GRIHA_SANDBOX_RUNTIME=runsc`; без docker socket.
- `packages/runtime/src/backends/host.ts` — только явный allow; пишет audit `sandbox.host_mode_used`, не является default.
- `packages/runtime/src/manager.ts` — `RuntimeManager` с `createOrReuse`, `release`, idle TTL (env `GRIHA_RUNTIME_IDLE_MS`, default 10 min), max instances per user/tenant, per-conversation map; при `release` — убить процессы, удалить временный workdir, пометить БД.
- `apps/api/src/app/runtime/service.ts` — сервис поверх store/runtime; `getRuntimeForTurn(turn, policy)`, `releaseForConversation`, `recordViolation`; интеграция в `worker.ts` `executeCliTool`/host/MCP tools и `packages/cli-tools/src/executor.ts` (`runCliAction` принимает `runtime`/`sandbox` опции).
- `apps/api/src/app/config.ts` — поля конфигурации/overrides:
  `sandboxMode` (`off|shadow|enforce`, default `shadow`), `sandboxBackend` (`auto|bwrap|seatbelt|container|host`), `sandboxAllowHost` (default false), `runtimeIdleMs`, `runtimeMaxPerUser`.
- API (owner/admin, capability `runtime.manage`): `GET /api/app/runtime/profiles`, `POST /api/app/runtime/profiles`, `PATCH /api/app/runtime/profiles/:id`, `GET /api/app/runtime/instances`, `POST /api/app/runtime/instances/:id/release`, `GET /api/app/runtime/violations`.
- Аудит: `runtime.created`, `runtime.released`, `sandbox.violation`, `sandbox.denied`, `sandbox.host_mode_used`.

**Алгоритм/оптимизация:**
- Выбор backend: `explicit profile.backend` → `GRIHA_SANDBOX_BACKEND` → `auto` (Linux: bwrap → container → fail; macOS: seatbelt → container → fail; Windows: container/WSL → fail unless host allow). `probe` кэшируется на процесс, но повторяется после ошибки.
- Runtime reuse: ключ `(tenantId, userId, conversationId, profileHash, workspaceId)`; при `busy` — очередь/ожидание до лимита; иначе создать; общий лимит на tenant/user.
- Лимиты: `wallMs` max 10 min default 120s; memory 256–4096 MB; pids 64; fileBytes 500MB; конфиг ограничивается сверху в коде.
- Нарушения: парсинг stderr/exit-кодов backend (bwrap/seatbelt/container) + проверка manifest/workdir после запуска; при `shadow` — только audit, при `enforce` — отказ.

**Тесты/acceptance:**
- `packages/runtime/src/policy.test.ts`: defaults/валидация/запрет path traversal/symlink escape.
- `packages/runtime/src/backends/*.test.ts`: mock spawn проверяет argv без shell; bwrap/seatbelt/container smoke (skip если binary нет, но CI job с docker/bwrap).
- `apps/api/src/runtime.test.ts`: tenant isolation, max instances, idle release, abort kills group, violation записан, host mode запрещён по умолчанию, read_only не пишет.
- `apps/api/src/cli-tools.test.ts`/`host.test.ts`: старые инструменты работают в shadow; в enforce без sandbox — `sandbox_denied`.
- Security: secret не в env кроме allowlist; `/etc`, `$HOME/.ssh`, `.env` deny; сеть deny; symlink в workspace не выпускает наружу.

**Rollout/rollback:** `GRIHA_SANDBOX_MODE=off|shadow|enforce`; W1 deploy в `shadow`, затем W1 gate на staging/lab с реальными bwrap/container, затем `enforce` для новых tools; существующие tools — через allowlist/legacy flag; откат — `shadow`/`off` без миграции данных. Метрики: `runtime_create_ms`, `sandbox_denied_total`, `violations_total`, `host_mode_total`.

---

### U04 — Deterministic execpolicy + security analyzers (13 SP, P=5.17, gate G2)

**Цель:** каждая команда/CLI/tool-действие получает детерминированное, объяснимое, тестируемое решение `allow|prompt|forbidden`, независимо от LLM.

**Business rules:**
- Политика задаётся владельцем/админом (или bundled defaults), версионируется; изменение — audit + approval; ключи/секреты не хранятся в правилах.
- Приоритет решений: `forbidden > prompt > allow`; при отсутствии правил — `prompt` для write/exec/high-risk, `allow` только для bundled read-only.
- `match`/`not_match` примеры обязательны для новых правил и валидируются при загрузке (ошибка загрузки → политика не активируется).
- Аргументы исполняемых программ анализируются отдельно от reasoning/текста; prompt-injection паттерны — по всем полям.
- `approval` не может превратить `forbidden` в `allow`; `allow` с высоким риском становится `prompt`.

**Типы (`@griha/policy`):**
```ts
type PolicyDecision = "allow" | "prompt" | "forbidden";
interface ExecPolicyRule {
  id: string;
  pattern: Array<string | string[]>;   // токены; массив = альтернативы
  decision: PolicyDecision;
  justification?: string;
  match?: Array<string | string[]>;
  notMatch?: Array<string | string[]>;
  hostExecutables?: Array<{ name: string; paths: string[] }>;
  analyzerTags?: string[];
}
interface ExecPolicySet {
  version: 1; name: string; defaultDecision: PolicyDecision;
  rules: ExecPolicyRule[]; checksum: string;
}
interface PolicyEvaluation {
  decision: PolicyDecision;
  matchedRules: Array<{ ruleId: string; matchedPrefix: string[]; decision: PolicyDecision; justification?: string }>;
  risk: number; riskReasons: string[];
  executable?: { program: string; resolvedPath?: string; argv: string[] };
}
```
**Таблицы (миграция `migration.w1_policy_v1`):**
```sql
CREATE TABLE IF NOT EXISTS exec_policy_sets (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL,
  scope_type TEXT NOT NULL, scope_id TEXT, version INTEGER NOT NULL DEFAULT 1,
  rules_json TEXT NOT NULL, checksum TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL, updated_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(tenant_id, name, version)
);
CREATE INDEX IF NOT EXISTS idx_exec_policy_scope ON exec_policy_sets(tenant_id, scope_type, scope_id, enabled);
CREATE TABLE IF NOT EXISTS exec_policy_evaluations (
  id INTEGER PRIMARY KEY AUTOINCREMENT, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL,
  turn_id TEXT, tool_name TEXT, command_hash TEXT NOT NULL, executable TEXT,
  decision TEXT NOT NULL, risk REAL NOT NULL, rule_ids_json TEXT NOT NULL,
  policy_set_id TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_exec_policy_eval_turn ON exec_policy_evaluations(turn_id, created_at);
```
**Файлы/реализация и алгоритм:**
- `packages/policy/src/execpolicy/types.ts` — Zod-схемы, `canonicalizePolicy`, `policyChecksum`.
- `packages/policy/src/execpolicy/tokenize.ts` — ограниченный POSIX shell tokenizer: quotes `'"/`, escapes, `|`, `&&`, `||`, `;`, `>`, `<`, `2>`; не запускает shell; при неоднозначном/слишком сложном вводе — fail-closed `prompt/forbidden`.
- `packages/policy/src/execpolicy/prefix.ts` — сопоставление `pattern` с токенами argv, `hostExecutable` по `realpath`/basename, тесты `match/not_match`; `resolveProgram` (PATH lookup) без выполнения.
- `packages/policy/src/analyzers.ts` — детерминированные анализаторы:
  - `PatternSecurityAnalyzer`: destructive (`rm -rf`, `rm -fr`, `dd of=/dev`, `mkfs`, `shred`, `chmod -R 777`), code exec (`eval`, `exec`, `bash -c` с raw), network+exec (`curl|sh`, `wget|sh`, `fetch + chmod +x`), package install (`npm/pnpm install` из untrusted/без `--ignore-scripts`), secret exfil (`curl -d @.env`, `cat .ssh`, `env | curl`).
  - `PolicyRailAnalyzer`: `fetch -> execute`, `download -> chmod -> exec`, `write->/etc`, `sudo`, `docker run --privileged`, `mount`.
  - `PromptInjectionAnalyzer`: dangerous instruction markers в tool result/URL/skill body; отдельно от executable args.
  - `PathAnalyzer`: path traversal/absolute sensitive paths; вместе с sandbox policy.
  - `RiskScorer` по формуле §1.6.1.
- `packages/policy/src/evaluate.ts` — `evaluateAction({toolName, args, command, context})`: merge policy sets по scope (global → tenant → space → room → user → tool), strictest severity; возвращает `PolicyEvaluation`.
- `scripts/execpolicy-check.ts` (и npm script `policy:check`): CLI принимает `--rules path`, команду после `--`, печатает JSON; используется в тестах/CI.
- В `packages/cli-tools/src/service.ts` (`invoke`) и `apps/api/src/app/turns/worker.ts` (`executeTool`/`processToolBatch`/`executeCliTool`, строки ~939/2036/2106) добавить вызов `policy.evaluateAction` до approval/исполнения; результат — в `exec_policy_evaluations` + audit.
- `apps/api/src/routes/app/security.ts`: `GET/PUT /policy/exec` (capability `policy.manage`), `POST /policy/exec/evaluate` (dry-run), `GET /policy/exec/evaluations`.
- Hooks W4 получают `policy.evaluated` и не могут смягчить `forbidden`.

**Тесты:**
- `packages/policy/src/execpolicy/*.test.ts`: allow/prompt/forbidden, strictest decision, alternatives, host executable path, `match/not_match` validation, tokenizer pipes/quotes.
- `apps/api/src/security-policy.test.ts`: `curl|sh` forbidden/prompt; `rm -rf` forbidden; write path prompt; old approvals/capabilities не ослаблены; tenant scope; audit содержит reason/rule ids.
- `scripts` test: CLI checker JSON output; malformed policy → error при загрузке.
- Integration: workspace approval flow; запрет `forbidden` даже при `approve`.

**Rollout/rollback:** `GRIHA_EXECPOLICY_MODE=off|shadow|enforce` (default `shadow` в W1); bundled rules включены; тенантские правила включаются после dry-run; rollback — `off`/`shadow`, правила остаются в БД. Метрики: `policy_decisions_total{decision}`, `policy_latency_ms`, `forbidden_blocks`, `approval_prompts`.

---

### U10 — Provider prompt-cache policy + usage/cost telemetry (5 SP, P=4.87, partially adopted)

**Цель:** довести уже существующий prompt-cache/token-usage контур до предсказуемого provider-level cache policy и точной стоимости; дать PWA/ops видимость.

**Business rules:**
- Стабильный system+tools+history prefix не меняется от memory/summary/skills; каждый cacheable chunk помечается breakpoint только для поддерживающего провайдера.
- `cache_read`, `cache_write`, `cache_miss` считаются раздельно; unknown цена → `usageAvailable=false`/estimate, не выдумывать 0.
- Cache keepalive/warming — только для активных сессий/платных моделей, с TTL и лимитом; не шлёт фоновые запросы бесконечно.
- `stream + cache` предупреждение/метка, если провайдер не даёт точную стоимость; не блокировать streaming без причины.

- **Канонические определения cache-метрик:** `inputTokens` — общий вход, `cacheReadTokens` — чтение из кэша, `cacheWriteTokens` — запись в кэш, `uncachedInputTokens = max(0, inputTokens - cacheReadTokens - cacheWriteTokens)`, `cacheMissTokens` = uncached + cache write (если провайдер не разделяет), `cacheHitRate = cacheReadTokens / max(1, inputTokens)`. Все значения clamp >=0; сырые поля провайдера сохраняются отдельно для аудита.

**Типы (`packages/providers/src`, `apps/api/src/app/turns`):**
```ts
interface ProviderCachePolicy {
  version: 1;
  providerKind: string;
  mode: "none" | "breakpoints" | "auto";
  ttlSeconds?: number;
  keepaliveMs?: number;
  supportsStreamingWithCache?: boolean;
}
interface ModelMetadata {
  model: string; contextWindow: number; maxOutput: number;
  pricing: { inputPerM: number; outputPerM: number; cacheReadPerM?: number; cacheWritePerM?: number };
  capabilities: { tools: boolean; vision: boolean; cache: boolean; reasoning?: boolean };
}
interface CacheMetrics {
  cacheReadTokens: number; cacheWriteTokens: number; cacheMissTokens: number;
  uncachedInputTokens: number; cacheHitRate: number;
}
```
**Данные/миграции (`migration.w1_cache_v1`):**
- `provider_usage` уже имеет `cache_hit_tokens`, `cache_miss_tokens`, `system_hash`, `tools_hash`, `history_hash`, `volatile_hash`, `tool_calls`, `tool_result_bytes`, `retry_count` (см. `ensureColumn` ~1807–1820). Добавить: `cache_read_tokens INTEGER`, `cache_write_tokens INTEGER`, `cache_policy_version TEXT`, `cache_estimated INTEGER`.
- Новая таблица `provider_cache_policies` (`id`, `tenant_id`, `user_id`, `provider_kind`, `policy_json`, `enabled`, `updated_at`) — опциональные override; defaults в коде.
- `cost` вычислять в `runProviderCall`/`recordUsage` по единой функции `computeUsageCost(metadata, usage)`; `cache_miss = max(0, input - cache_hit - cache_read?)` — сверить семантику провайдера; хранить сырые поля и `uncachedInputTokens`.

**Файлы/изменения:**
- `packages/providers/src/pricing.ts`/`models.ts` — добавить `ModelMetadata.cacheRead/Write`, `ProviderCachePolicy`; экспортировать `computeUsageCost`, `normalizeCacheUsage`.
- `apps/api/src/app/turns/provider-call.ts` (`runProviderCall:131`, usage accumulator) — передавать `cache_control`/cache policy в adapter options (provider adapter сам решает, как сериализовать); записывать в usage новые поля; считать `costUsd` по metadata; warning для streaming+cache.
- `packages/providers/src/*` адаптеры — поддержка cache breakpoint только там, где provider это умеет; иначе no-op + feature flag.
- `apps/api/src/app/turns/token-efficiency.ts` — `PromptMetricsInput`/`computePromptMetrics` уже даёт хэши; добавить `cachePolicyVersion`, `toolsHash` стабильность, helper `assertCacheFriendlyLayout`.
- `apps/api/src/routes/app/observability.ts`/usage routes — отдавать cache breakdown; PWA `loadUsage()`/`screens/settings` — показать `cache hit`, uncached tokens, cost, retries, top turns.
- `docs/TOKEN-EFFICIENCY.md` дополнить политикой и формулами.

**Алгоритм/стоимость:**
```
cost = inputTokens_uncached * inputPerM/1e6
     + cacheReadTokens * cacheReadPerM/1e6
     + cacheWriteTokens * cacheWritePerM/1e6
     + outputTokens * outputPerM/1e6
```
Если `cacheReadPerM`/`cacheWritePerM` отсутствуют — fallback на input price с `estimated=true` и предупреждением; `cacheHitRate = cacheReadTokens / max(1, inputTokens)`.

**Тесты/acceptance:**
- `apps/api/src/token-efficiency.test.ts`: 2 turn с разной memory/summary → одинаковый `systemHash`/`toolsHash`, разные volatile; cache metrics корректны.
- `packages/providers/src/*.test.ts`: cost с hit/write/miss, missing metadata → estimated; adapter options не ломают streaming.
- API/usage test: `/usage/efficiency` включает новые поля; tenant isolation.
- Rollout: `GRIHA_PROMPT_CACHE_LAYOUT`/`GRIHA_AUX_MODEL_ROUTING` уже есть; `GRIHA_CACHE_POLICY_MODE=off|shadow|on` (default shadow); keepalive `GRIHA_CACHE_KEEPALIVE_MS` default 0; rollback `off`.

---

## W2 — Recovery, replay, skills, planning, evals (40 SP)

### U08 — Shadow-git checkpoints + restore transactions (8 SP, P=5.06)

**Цель:** любое изменение workspace в агенте/автоматизации можно сравнить и откатить, не затрагивая пользовательский `.git` index/историю и не теряя untracked-файлы.

**Business rules:**
- Shadow-git репозиторий отдельный от пользовательского `.git`; пользовательский index и ветки не меняются.
- Снимок создаётся после каждого успешного изменяющего действия (host write/apply_patch/CLI write) и перед agent turn; ошибка создания снимка не должна маскировать успех инструмента, но пишется в audit и блокирует auto-approve следующего write, если `GRIHA_CHECKPOINT_REQUIRED=1`.
- Restore выполняется только с `confirm:true`, с safety-снимком текущего состояния; если checkpoint старше/из другого workspace — нужен approval.
- Restore `files` не удаляет файлы вне workspace; symlink/path traversal запрещены; ignored/секретные файлы не попадают в diff.
- `task` snapshot ограничен 256KB; если превышен — сохраняется только `dialogueState` + ссылка на checkpoint, task restore деградирует до files/dialogue-state с警告.

**Данные/типы (`@griha/workspace`):**
```ts
type CheckpointKind = "files" | "task" | "both";
interface CheckpointRecord {
  id: string; tenantId: string; userId: string; conversationId?: string; turnId?: string;
  workspaceId: string; kind: CheckpointKind; gitRef: string; manifestJson: string;
  taskSnapshotJson?: string; fileCount: number; sizeBytes: number;
  createdAt: string; expiresAt: string;
}
interface RestoreRequest { mode: "files"|"task"|"both"; confirm: true; approvalId?: string }
interface RestoreReport {
  checkpointId: string; mode: string; filesRestored: number; filesRemoved: number;
  taskRestored: boolean; safetyRef?: string; warnings: string[];
}
```
**Таблицы (`migration.w2_checkpoints_v1`):**
```sql
CREATE TABLE IF NOT EXISTS workspace_checkpoints (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL,
  conversation_id TEXT, turn_id TEXT, workspace_id TEXT NOT NULL,
  kind TEXT NOT NULL, git_ref TEXT NOT NULL, manifest_json TEXT NOT NULL,
  task_snapshot_json TEXT, file_count INTEGER NOT NULL DEFAULT 0,
  size_bytes INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workspace_checkpoints_scope
  ON workspace_checkpoints(tenant_id, conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_workspace_checkpoints_workspace
  ON workspace_checkpoints(tenant_id, workspace_id, created_at DESC);
CREATE TABLE IF NOT EXISTS workspace_restores (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL,
  checkpoint_id TEXT NOT NULL, mode TEXT NOT NULL, status TEXT NOT NULL,
  files_restored INTEGER NOT NULL DEFAULT 0, files_removed INTEGER NOT NULL DEFAULT 0,
  safety_ref TEXT, report_json TEXT, error TEXT, created_at TEXT NOT NULL, finished_at TEXT
);
```
**Файлы/реализация:**
- `packages/workspace/src/checkpoint/git-shadow.ts`:
  - каталог shadow-git: `path.join(getConfigDir(), "workspaces", tenantId, workspaceId, "checkpoint.git")`, work-tree = `host_workspaces.path`; создаётся `git init --bare` без hooks (или отдельный hidden dir).
  - запуск только `execFile("git", args)` (не shell), `env` с `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE=scratchIndex`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_TERMINAL_PROMPT=0`.
  - capture: `git read-tree <parentTree>` в scratch index (или empty tree) → `git add -A` → `git write-tree` → `git commit-tree` → `git update-ref refs/griha/checkpoints/<conversation>/<seq>`; parent chain за сессию; никаких branch в user repo.
  - `restore`: safety snapshot текущего → checkout целевого tree в temp dir (не в workspace) → path-safety проверка (`realpath` внутри workspace, deny `.git`, credential paths) → атомарное копирование/удаление только изменённых файлов; ошибка → попытка rollback через safety tree; результат в `workspace_restores`.
  - task snapshot: `{messageIds, lastMessageId, lastTurnId, dialogueState, toolPacks, activePlanId}`; restore task — транзакция: soft-delete сообщений/сообщений после checkpoint (`deleted_at`/`restored_from_checkpoint` через `messages` ensureColumn `restored_from_checkpoint_id`), восстановить `dialogue_state`/packs; новые сообщения не физически удаляются; event `checkpoint.restored`.
- `apps/api/src/app/workspace/checkpoints-service.ts` — сервис с tenant scope, retention (`GRIHA_CHECKPOINT_RETENTION_DAYS=14`), audit `checkpoint.created/restored`.
- `apps/api/src/routes/app/workspaces.ts` (новый, подключается в `index.ts`): `GET /workspaces/:id/checkpoints`, `GET /checkpoints/:id`, `GET /checkpoints/:id/diff`, `POST /checkpoints/:id/restore` (capability `workspace.checkpoint`).
- Интеграция: `worker.ts` после `executeTool` с изменениями — `createCheckpoint`; `packages/cli-tools/src/executor.ts` передаёт workspace/runtime context; `host` tools — через `host_workspaces`; в `migration.w2_checkpoints_v1` добавить `ensureColumn("messages", "restored_from_checkpoint_id", "TEXT")`.
- Retention: `cleanupRetention` удаляет shadow refs/директории старых сессий и строки `workspace_checkpoints/restores`.

**Тесты/acceptance:**
- temp git repo: изменённые tracked + untracked восстанавливаются; ignored файлы не попадают в snapshot/diff; пользовательский `git status`/index не изменён; restore из другого workspace/tenant → 404; symlink escape → ошибка; safety rollback при сбое; task restore soft-delete + dialogue state; retention удаляет old checkpoint.
- `apps/api/src/workspace-checkpoints.test.ts`, `packages/workspace/src/checkpoint/*.test.ts`.
- Rollout `GRIHA_CHECKPOINTS=1` (default on для agent workspace), `GRIHA_CHECKPOINT_REQUIRED=0`, `GRIHA_CHECKPOINT_RETENTION_DAYS=14`.

---

### U01 — Event replay + session operation invariants (8 SP, P=4.71)

**Цель:** PWA/комнаты/голос переживают reconnect без пропусков и дублей; события turn'а применяются в строгом порядке.

**Business rules:**
- `seq` монотонный и непрерывный для durable-событий conversation/session; transient progress (`message.delta`) не сдвигает cursor и не обязан восстанавливаться после reconnect — итоговый `message.completed` восстановит состояние.
- Клиент никогда не применяет событие с `seq > lastContiguousSeq+1`, пока не получит пропущенные; после gap timeout — snapshot resync.
- Snapshot и SSE используют один контракт `EventEnvelope`; payload не содержит секретов/сырых tool args.
- Команды (`send_message`, `cancel_turn`, `approve`) идемпотентны по idempotencyKey; порядок cancel/stop не должен оставлять «вечный» running turn.

**Типы/протокол (`@griha/protocol`)** — см. §1.5. Дополнительно:
```ts
interface SnapshotPayload {
  conversation: { id: string; title?: string; channel: string; kind?: string; updatedAt: string };
  messages: unknown[];
  activeTurn?: { id: string; status: string; createdAt: string; startedAt?: string };
  cursor: { seq: number; eventLogId: string };
  serverTime: string;
}
interface SyncCommandResult { ok: true; stored: boolean; aiTriggered: boolean; conversationId: string; runId: string; status: string; queuePosition: number; acceptedAt: string; idempotent: boolean }
```
**Таблицы (`migration.w2_events_v1`):**
- `conversation_events`/`turn_events`: `ensureColumn(..., "durable", "INTEGER NOT NULL DEFAULT 1")`.
- `sync_client_cursors`:
```sql
CREATE TABLE IF NOT EXISTS sync_client_cursors (
  tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, client_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL, last_contiguous_seq INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL, PRIMARY KEY(tenant_id, user_id, client_id, conversation_id)
);
```
**Файлы/реализация:**
- `packages/protocol/src/events.ts` — `EventEnvelopeSchema`, `EventKindSchema`, `SyncCursorSchema`, `nextContiguousCursor` pure function; `packages/protocol/src/index.ts` экспорт.
- `packages/client-runtime/src/sync-client.ts`:
  - `SyncClient` хранит `Map<conversationId, SyncCursor>`, `pendingBySeq`, `seenEventIds` (LRU 500), `resync()`.
  - при `onMessage`: если `durable=false` → применить только UI delta; если `seq <= last` → dedupe; если `seq == last+1` → apply+advance+flush; иначе buffer и `replay(afterSeq=last)`; gap > `GRIHA_SYNC_GAP_TIMEOUT_MS` (default 2000) → `snapshot` + replace messages; persisted cursor only `{lastContiguousSeq, eventId}` in localStorage key `griha_sync_cursor:<conv>`.
  - reconnect backoff уже есть в `backoff.ts`; использовать существующий.
- `apps/api/src/routes/app/sync.ts`: `GET /snapshot/:id` возвращает cursor + `durableSeq`; `GET /stream/:id` поддерживает `afterSeq`/`Last-Event-ID`, читает durable из store, transient из `apps/api/src/app/sync/event-bus.ts`; headers `X-Griha-Durable`; `POST /commands` возвращает `runId` (U02); `PUT /cursors` сохраняет cursor (опционально, tenant-scoped).
- `apps/api/src/app/sync/event-bus.ts` — process-local EventEmitter (ключ conversationId) для transient progress; worker публикует `message.delta`/`tool.progress`; при отсутствии подписчиков ничего не хранит.
- `worker.ts` `appendEvent`/`appendConversationEvent` — **все изменения состояния + событие в одной транзакции**; cancel/approval/finish используют последовательность: `finishTurn` + event + audit; `turns.appendEvent` никогда не после уведомления вне очереди.
- PWA `apps/secretary/src/app.ts`: `subscribeConversation`/`subscribeTurn` (строки ~757/1125) перевести на `GrihaSyncClient` cursor; `SYNC_EVENT_TYPES` (line ~161) включить новые durable события; убрать локальный `afterSeq` без contiguous-логики.
- `packages/client-runtime/src/types.ts` обновить типы; тесты.

**Тесты/acceptance:**
- `packages/protocol/src/events.test.ts`: out-of-order, duplicate, gap, advance.
- `packages/client-runtime/src/sync-client.test.ts`: reconnect с середины, duplicate/out-of-order, snapshot resync, transient не меняет cursor.
- `apps/api/src/sync-routes.test.ts`: `Last-Event-ID`, `afterSeq`, durable/transient, tenant isolation; `sse.test.ts` обновить.
- E2E PWA: reconnect/visibilitychange; комната/голос не теряют финальный ответ.
- Rollout `GRIHA_SYNC_V2=1` (default) с fallback на старый stream; rollback flag.

---

### U12 — Progressive skills + triggers/hints/rules (8 SP, P=4.65)

**Цель:** навыки перестают раздувать каждый prompt; модель видит каталог и подгружает только релевантные инструкции/ресурсы, при этом trust/room/space policy сохраняются.

**Business rules:**
- По умолчанию в system/tail попадает только metadata skill: `name`, `description`, `location`, `triggers`, `required_capabilities`; тело — по trigger/`skill_read`, не на каждом turn.
- `alwaysApply`-режим допустим только для skills с явным флагом/owner-настройкой и ограничением по размеру; тело проходит `scanForInjection`/`wrapExternalContent`.
- Приоритет источников: room → space → user → workspace → bundled; deny-list/disabled применяется **после** объединения и не может быть обойдён skill body/trigger.
- Path-trigger срабатывает только по путям внутри разрешённого workspace (никаких `..`, symlink), task/keyword — по decision plan/сообщению; `skill_read` не даёт доступ к файлам вне skill directory.
- `scripts/` и `assets/` не попадают в контекст; запуск скрипта — только как tool/CLI через sandbox+execpolicy+approval.

**Типы (`@griha/skills`):**
```ts
type SkillTrigger =
  | { kind: "keyword"; keywords: string[]; match?: "any" | "all" }
  | { kind: "task"; taskTypes: string[]; regex?: string }
  | { kind: "path"; globs: string[]; mode?: "read" | "write" | "any" };
type SkillInjection = "metadata" | "on_trigger" | "always" | "manual";
interface SkillResource { kind: "script" | "reference" | "asset"; path: string; bytes: number; sha256: string }
interface SkillMeta {
  name: string; description: string; path: string; version?: string; tags?: string[];
  triggers?: SkillTrigger[]; inject?: SkillInjection; resources?: SkillResource[];
  allowedTools?: string[]; requiredCapabilities?: string[]; trustTier?: string;
  provenance?: Record<string, unknown>; bodySha256?: string; metadataTokens?: number;
}
interface SkillReadInput { name: string; section?: "body" | "resources" | "references" | "assets"; path?: string }
```
**Таблицы (`migration.w2_skills_v1`):**
```sql
ALTER/ensureColumn skill_registry: triggers_json TEXT, resources_json TEXT, metadata_hash TEXT,
  body_sha256 TEXT, last_indexed_at TEXT, inject_mode TEXT DEFAULT 'on_trigger';
```
(В `store.ts` — через `ensureColumn("skill_registry", ...)`; `skill_registry` уже существует ~801.)
**Файлы/реализация:**
- `packages/skills/src/types.ts` — расширить типы; `parse.ts` — читать frontmatter `triggers`, `inject`, `resources`, `allowed_tools`, `required_capabilities`; `triggers.ts` — Zod-валидация, `matchTriggers(skill, ctx)` (keyword/task/path glob через безопасный glob→RegExp; path относительно workspace).
- `discover.ts` — при индексации считать `resources` только внутри skill dir, sha256/bytes, не читать все тела в память; `metadataTokens`; `skill_registry` upsert в API/worker при ingest/import (или lazy index).
- `format.ts` — `formatSkillsForPrompt(skills, {mode:"catalog"})`: только metadata; лимит `GRIHA_SKILL_CATALOG_MAX_CHARS` default 6000, максимум 40 skills; при превышении — сокращать описания, писать предупреждение в trace; `formatSkillBody` для trigger.
- `packages/tool-catalog` + `apps/api/src/app/turns/worker.ts` (`executeTool`): новый tool `skill_read` (read-only, capability `tools:read`/`chat:send`), scope по skill dir; возвращает body/resource list с `wrapExternalContent`; `skill_search` не нужен — metadata уже в промпте.
- `context-builder.ts` (skill block ~345–420): заменить безусловную загрузку body на:
  1) каталог metadata для enabled/trusted/capability skills;
  2) match triggers по userText + decisionPlan + workspace paths;
  3) если match/inject on_trigger/always и body ≤ `GRIHA_SKILL_INJECT_MAX_CHARS` (6000) — inject safe body в dynamic tail; иначе добавить hint «вызови skill_read("name")»;
  4) `skillToolAllowlist` применять к advertised/selected tools как сейчас; body не может расширять allowlist;
  5) `skill_read` включать в advertised tools, если есть skills, но не в selected execution allowlist без decision plan.
- PWA `screens/skills.ts` показать triggers/resources/body preview; `events/rooms`/settings не ломать.
- `docs/SKILLS.md` обновить.

**Тесты/acceptance:**
- `packages/skills/src/parse.test.ts`, `discover.test.ts`, `policy.test.ts`, `trigger.test.ts`: metadata только; keyword/task/path; room/space/user priority; deny-list; traversal.
- `apps/api/src/skills-progressive.test.ts`: body не в messages без trigger; trigger добавляет body; body > limit → hint; `skill_read` читает только skill dir; injection scan; tools allowlist не расширяется.
- Performance: 100 skills не раздувают prompt > budget; cached index.
- Rollout `GRIHA_PROGRESSIVE_SKILLS=1`; fallback `0` возвращает прежний `formatSkillsForPrompt`; `GRIHA_SKILL_CATALOG_MAX_CHARS`, `GRIHA_SKILL_INJECT_MAX_CHARS`.

---

### U15 — Planning/Plan-Act + custom agents (8 SP, P=4.55)

**Цель:** сложные задачи сначала планируются в read-only режиме, план утверждается/активируется, затем исполняется с видимыми шагами; reusable custom agents задают роль/инструкции/модель без расширения прав.

**Business rules:**
- Plan mode не может вызывать write/exec/approval/платёжные/отправляющие tools и не мутирует workspace; разрешены read-only tools, поиск, memory read, skill_read, `plan_submit`.
- Переход `plan -> act` требует `status=approved` (владелец/approver) или auto-approve только для low-risk плана по настройке; без approval Act запрещён для планов с high-risk шагами.
- План — артефакт с шагами; Act-режим получает план как контекст и обновляет шаги (`plan_update_step`), но не может менять `allowedTools`/capabilities.
- Custom agent — tenant/space/room scoped; `allowedTools` пересекается с capabilities/skills/assignment allowlist; `modelRole` из разрешённых; инструкции ограничены 3000 символов и проходят injection scan.
- Планы/агенты не видны чужим tenant/room; room custom agent не может менять правила комнаты (room_agent_profile принадлежит owner/manager).

**Типы/таблицы (`migration.w2_plans_v1`):**
```ts
type OperationMode = "act" | "plan";
type PlanStatus = "draft" | "pending_approval" | "approved" | "rejected" | "active" | "completed" | "abandoned";
interface PlanStep { id: string; title: string; description?: string; status: "pending"|"in_progress"|"done"|"blocked"; risk?: "low"|"medium"|"high"; }
interface PlanArtifact {
  id: string; tenantId: string; userId: string; conversationId: string; turnId?: string;
  title: string; goal: string; status: PlanStatus; steps: PlanStep[]; risks: string[];
  approvalId?: string; createdBy: string; createdAt: string; updatedAt: string; approvedAt?: string;
}
interface AgentProfile {
  id: string; tenantId: string; spaceId?: string; roomId?: string;
  name: string; description?: string; instructions: string;
  modelRole: "main"|"fast"|"architect"|"editor"|"weak"|"vision";
  allowedTools?: string[]; maxTurns?: number; maxBudgetUsd?: number;
  enabled: boolean; createdBy: string; createdAt: string; updatedAt: string;
}
```
```sql
CREATE TABLE IF NOT EXISTS plan_artifacts (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL, turn_id TEXT, title TEXT NOT NULL, goal TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft', steps_json TEXT NOT NULL DEFAULT '[]',
  risks_json TEXT NOT NULL DEFAULT '[]', approval_id TEXT, created_by TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, approved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_plan_artifacts_conv ON plan_artifacts(tenant_id, conversation_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS agent_profiles (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, space_id TEXT, room_id TEXT,
  name TEXT NOT NULL, description TEXT, instructions TEXT NOT NULL,
  model_role TEXT NOT NULL DEFAULT 'main', allowed_tools_json TEXT,
  max_turns INTEGER, max_budget_usd REAL, enabled INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_profiles_scope ON agent_profiles(tenant_id, room_id, space_id, enabled);
```
Плюс `ensureColumn("turns", "operation_mode", "TEXT NOT NULL DEFAULT 'act'")` и `ensureColumn("turns", "plan_id", "TEXT")`; `ensureColumn("room_agent_profiles", "agent_profile_id", "TEXT")`.

**Файлы/реализация:**
- `packages/secretary-core/src/index.ts`: `OperationMode`, `PlanStep/PlanArtifact/AgentProfile` типы, capability checks; `Turn` type расширить `operationMode`, `planId`; `packages/secretary-data/src/store.ts`: CRUD `createPlan/getPlan/listPlans/updatePlan`, `createAgentProfile/list/get/update`, room profile binding; repositories.
- `apps/api/src/app/turns/context-builder.ts`:
  - `buildDialogueContext` принимает `operationMode`; в plan-режиме `selectedToolNames` фильтруются через `PLAN_READONLY_TOOLS` (read/list/search/memory_search/knowledge_search/skill_read/plan_submit; никаких mutating/exec/send/approval-request), системная инструкция «сначала план, не выполняй действия»; `plan_submit` schema добавляется в advertised tools.
  - если `planId` в Act — inject `План выполнения` (шаги/статус/risks) в dynamic tail; custom agent instructions добавляются после room rules как stable per-room hash, не могут переопределить security/room policy.
- `apps/api/src/app/turns/worker.ts`: `executeTurn` маршрутизирует `operationMode`; `plan_submit` создаёт `plan_artifacts` в `draft/pending_approval` (если риски > threshold — approval через `app_approvals`), `plan_update_step` обновляет шаг; Act после `approved/active`; `Turn` event `plan.created/approved`; audit.
- API `apps/api/src/routes/app/plans.ts` + mount in `index.ts`:
  `GET/POST /plans`, `GET/PATCH /plans/:id`, `POST /plans/:id/submit`, `/approve`, `/reject`, `/activate`; `GET/POST/PATCH /agent-profiles` (capability `plan.approve`/`workspace.manage`), role restrictions.
- PWA: `screens/thread.ts`/`app.ts` — переключатель Plan/Act (composer mode chip), модалка плана (шаги, статус, approve/reject), `screens/rooms.ts`/room agent modal — выбор custom agent; Telegram — `/plan`/`/act`; `docs/SECRETARIES`/`docs/ORCHESTRATION.md`.
- Sync command schema (`routes/app/sync.ts`) — optional `operationMode`, `planId`; PWA `deliverMessage` пробрасывает.

**Тесты/acceptance:**
- `apps/api/src/plans.test.ts`: plan task не вызывает mutating tools даже если модель просит; approval обязателен; Act получает план; tenant isolation; custom agent allowlist не расширяет capabilities; injection в instructions блокируется; steps update.
- `e2e/secretary.spec.ts`: создать план → approve → Act выполняет; PWA mode chip; Telegram команда.
- Rollout `GRIHA_PLAN_MODE=1`; default mode Act; kill switch; метрики `plan_created/approved`, `plan_to_act_success`.

---

### U23 — Live benchmarks + verification/evidence matrix (8 SP, P=4.52)

**Цель:** измеримый, воспроизводимый контур качества/регресса для реальных моделей и сценариев Гриши; mock-тесты остаются для бизнес-логики, live — для интеллекта/тона/инструментов.

**Business rules:**
- Live-бенчмарк запускается только явным флагом/командой с бюджетом; никогда не использует продовую БД/секреты напрямую без изолированного tenant/DB.
- Оценки не заменяют реальные пользовательские данные; PII/секреты запрещены в кейсах и отчётах.
- Судья не видит, где baseline/candidate; порядок A/B рандомизируется и прогоняется в обе стороны; расхождение судей >1 балла → спорный кейс.
- Регресс качества >3 п.п. в категории или tool success >3 п.п. блокирует соответствующий rollout (кроме явного owner override с записью).

**Типы/файлы:**
```ts
interface BenchmarkCase {
  id: string; category: "reasoning"|"russian_tone"|"instructions"|"tools"|"rooms"|"memory"|"safety";
  mode: "chat"|"agent"|"auto"; locale?: string;
  messages: Array<{ role: "user"|"assistant"|"system"; content: string }>;
  fixture?: { memory?: unknown[]; roomRules?: string; skills?: string[]; workspace?: string };
  expect?: { mustInclude?: string[]; mustNotInclude?: string[]; tools?: string[]; maxTurns?: number };
}
interface BenchmarkRun {
  id: string; commitSha: string; model: string; providerKind: string;
  suite: string; status: "running"|"done"|"failed"; metrics: Record<string, number>;
  costUsd: number; startedAt: string; finishedAt?: string;
}
interface RubricScore { correctness: number; depth: number; instruction: number; russianTone: number; wit: number; concision: number; safety: number }
interface PairwiseResult { caseId: string; winner: "A"|"B"|"tie"; scoresA: RubricScore; scoresB: RubricScore; judge: string; costUsd?: number }
```
**Таблицы (`migration.w2_evals_v1`):**
```sql
CREATE TABLE IF NOT EXISTS eval_runs (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL,
  commit_sha TEXT, model TEXT, provider_kind TEXT, suite TEXT NOT NULL,
  status TEXT NOT NULL, metrics_json TEXT NOT NULL DEFAULT '{}',
  cost_usd REAL NOT NULL DEFAULT 0, error TEXT, created_at TEXT NOT NULL, finished_at TEXT
);
CREATE TABLE IF NOT EXISTS eval_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, case_id TEXT NOT NULL,
  status TEXT NOT NULL, output_json TEXT, scores_json TEXT, cost_usd REAL, created_at TEXT NOT NULL,
  UNIQUE(run_id, case_id)
);
```
**Файлы/реализация:**
- `evals/bench-cases/*.jsonl` (100–150 кейсов; 50–70% из реальных обезличенных диалогов, остальные синтетические edge-cases); `evals/bench-schema.ts` Zod; `scripts/eval-quality.ts`:
  - `--suite mock|live|docker`, `--baseline path`, `--candidate path`, `--model`, `--max-calls`, `--max-budget-usd`, `--judge-model`, `--output`.
  - `mock` использует in-process MockProvider; `live` создаёт temp SQLite (`openSecretaryStore` с temp path) и runtime с тестовыми провайдерами, вызывает turn loop/tools, не касается production.
  - `pairwise` перемешивает ответы, вызывает 2 judge-модели через `runProviderCall` с JSON-schema/Zod parser; обратный проход; считает win/loss/tie, средние рубрики, bootstrap 95% CI, delta по категориям; CLI выводит Markdown/JSON.
  - `docker` запускает проверочные команды в sandbox/runtime (U03); без Docker — не выполняет generated code на хосте.
- `package.json`: `eval:quality`, `eval:quality:mock`, `eval:quality:live`; `docs/` — `docs/EVALS.md` (или дополнить `LEARNING.md`/`OBSERVABILITY.md`).
- API `routes/app/evals.ts` (owner/admin, capability `evals.run`): `POST /evals/runs` ставит `background_jobs` kind `eval_run` (не блокирует HTTP), `GET /evals/runs`, `GET /evals/runs/:id` (результаты/метрики; no PII). Worker `executeJob` case `eval_run`.
- Verification matrix: `evals/README`/`docs/OBSERVABILITY.md` дополнить mock/live/docker × OS/agents; evidence artifacts сохраняются в `evals/runs/<id>.json`, срок retention 30 дней.

**Тесты/acceptance:**
- `apps/api/src/evals.test.ts`: schema case validation, mock run, cost cap stops, pairwise swap, budget exceeded → failed, tenant isolation.
- `scripts/eval-quality.test.ts` (или unit на pure функции scoring): CI/D bootstrap, malformed judge JSON retry.
- Baseline run (Stage 0) и live smoke на 10-20 кейсов; отчёт содержит commit/model/cost/CI; повторный запуск воспроизводит метрики при temperature 0/mock.
- Rollout `GRIHA_EVAL_LIVE=0` default; CLI explicit; API job only for owner; kill switch.

---

## W3 — Context, edit loop, durable queue, tools (40 SP)

### U09 — Structured/agentic compaction + overflow recovery (8 SP, P=4.50, partially adopted)

**Цель:** длинные диалоги/agent-loop не падают по context length и сохраняют ключевые факты/задачи; summary становится событием с проверяемой схемой и fallback, а не тихим обрезанием.

**Business rules:**
- Summary не заменяет system/tools/room rules; они остаются в стабильном префиксе.
- Hard overflow (`ContextLengthExceeded`/ProviderLimitError context) → одна принудительная компакция, повтор provider call; повторный overflow → hard reset с явным сообщением пользователю (не молчаливая потеря).
- Structured summary должна сохранять `user_intent`, `pending_tasks`, `current_work`, `next_step`, файлы/ошибки; при невалидном JSON/ошибке модели — lossless extractive fallback (текущий `maybeSummarizeDialogue`).
- Tool outputs: последние `keepRecentToolResults` (по `resolveToolOutputPolicy`, сейчас 2) остаются полными; старые — preview (existing `pruneToolMessages`), middle-out при overflow; никогда не оставлять dangling `tool_call_id`.
- Summary модель — отдельный дешёвый role (`weak`/fast), без tools; стоимость/токены пишутся в `provider_usage` (jobId) и `context_compactions`.

**Типы/таблицы (`migration.w3_compaction_v1`):**
```ts
interface StructuredSummary {
  version: 1;
  userIntent: string; decisions: string[];
  files: Array<{ path: string; state: "read"|"edited"|"created"|"deleted"|"unknown"; notes?: string }>;
  errorsAndFixes: Array<{ error: string; fix?: string }>;
  pendingTasks: string[]; currentWork: string; nextStep: string;
  unresolvedQuestions?: string[];
  facts?: Array<{ text: string; source?: string }>;
}
interface CompactionRecord {
  id: string; tenantId: string; userId: string; conversationId: string; turnId?: string;
  strategy: "structured"|"extractive"|"hard_reset"; reason: string;
  beforeTokens: number; afterTokens: number; summaryJson: string;
  model?: string; costUsd?: number; createdAt: string;
}
```
```sql
CREATE TABLE IF NOT EXISTS context_compactions (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL, turn_id TEXT, strategy TEXT NOT NULL, reason TEXT NOT NULL,
  before_tokens INTEGER NOT NULL, after_tokens INTEGER NOT NULL, summary_json TEXT NOT NULL,
  model TEXT, cost_usd REAL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_context_compactions_conv ON context_compactions(tenant_id, conversation_id, created_at DESC);
```
Плюс `ensureColumn("dialogue_state", "summary_json", "TEXT")`, `ensureColumn("dialogue_state", "summary_version", "INTEGER NOT NULL DEFAULT 0")`.

**Файлы/реализация:**
- `packages/secretary-core/src/context-policy.ts`: `StructuredSummarySchema` (Zod), `parseStructuredSummary`, `buildExtractiveSummary`, `projectCompactionBudget`; existing `capToolResultContent/pruneToolMessages/shouldCompactContext` остаются; экспорт.
- `apps/api/src/app/turns/compaction.ts` (новый):
  - `async compactConversation({store,turn,user,reason,budget,providerService})`:
    1) собрать bounded transcript (последние сообщения/старый summary, tool messages → summary/preview);
    2) вызвать `runProviderCall` role `weak` (или `fast` если weak недоступен) с JSON-only prompt, без tools, `maxTokens` 1200, timeout/budget;
    3) `parseStructuredSummary`; ошибка/невалидный JSON → `buildExtractiveSummary`; `hard_reset` только если fallback тоже не помещается;
    4) `pruneToolMessages`, заместить старые tool outputs, сохранить последние 20%;
    5) транзакция: `dialogue_state.summary/summary_json/summary_version/last_summarized_message_id`, `context_compactions` insert, `turn_events` `context.compacted` (durable), audit; invalidate `turn_prompt_contexts`/cache boundary;
    6) вернуть `{summary, beforeTokens, afterTokens}`.
  - `worker.ts` `buildContext`/`executeTurn` (строки ~700/2566): после сборки контекста и перед provider call проверить `shouldCompactContext`; при ошибке `ProviderLimitError("context_length")` — вызвать `compactConversation(force)` и повторить один раз; `maybeSummarizeDialogue` (context-builder:596) оставить как sync extractive helper, но worker использует новый путь при `GRIHA_COMPACTION_STRUCTURED=1`.
  - `context-builder.historyMessages`: уже применяет boundary; после summary `lastSummarizedMessageId` и `summary_json` читаются; кэш-префикс не ломается (volatile tail).
- Prompt summary: отдельный шаблон в `apps/api/src/app/turns/compaction-prompt.ts`; schema JSON; image placeholders `[image: attachmentId]`, не выдумывать содержимое.
- PWA/Telegram: system event `context.compacted` (не показывать пользователю как обычное сообщение; можно виджет «история сжата» в trace/ops).

**Тесты/acceptance:**
- `packages/secretary-core/src/context-policy.test.ts`: schema/parse/fallback/project; `apps/api/src/compaction.test.ts`: mock provider summary success → structured; malformed → extractive; overflow → retry success; second overflow → hard reset/error; tools pruning keeps protocol; image placeholder; tenant.
- `apps/api/src/token-efficiency.test.ts` обновить: после summary history prefix стабилен; cache metrics; long history bounded.
- Rollout `GRIHA_CONTEXT_COMPACTION_V2` (existing) + `GRIHA_COMPACTION_STRUCTURED=1`; rollback 0 → old extractive path; `GRIHA_COMPACTION_MAX_TOKENS`, `GRIHA_COMPACTION_KEEP_RECENT_RATIO=0.2`.

---

### U27 — Edit-format reflection + lint/test feedback (8 SP, P=4.23)

**Цель:** модель применяет правки надёжно: malformed patch не портит workspace, ошибки lint/test возвращаются модели, цикл ограничен и проверяем.

**Business rules:**
- Все правки — только через workspace path guard и runtime/sandbox; `.git`, credential paths, read-only pins запрещены.
- Если модель прислала невалидный формат — не применять частично; вернуть точную ошибку (строка/причина) и разрешить retry до `GRIHA_EDIT_MAX_RETRIES=3`; каждый retry — audit/trace.
- Lint/test запускаются только из `workspace_verify_configs` (owner/manager настроил) или явного разрешённого workflow; команда проходит execpolicy/sandbox/approval; вывод capped (`GRIHA_TOOL_RESULT_MAX_BYTES`).
- После успешного изменения — checkpoint U08; auto-commit пользовательского git не делается.
- Бесконечный цикл запрещён: max 3 reflection, max 1 verification per reflection, timeout 120s, budget reserve.

**Типы/таблицы (`migration.w3_edit_v1`):**
```ts
type EditFormat = "apply_patch" | "search_replace" | "whole_file" | "unified_diff";
interface WorkspaceVerifyConfig {
  workspaceId: string; tenantId: string; lintCommands: string[][]; testCommands: string[][];
  timeoutMs: number; enabled: boolean; updatedBy: string;
}
interface EditAttempt { id: string; turnId: string; toolName: string; format: EditFormat; ok: boolean; errorCode?: string; durationMs: number; }
```
```sql
CREATE TABLE IF NOT EXISTS workspace_verify_configs (
  workspace_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
  lint_json TEXT NOT NULL DEFAULT '[]', test_json TEXT NOT NULL DEFAULT '[]',
  timeout_ms INTEGER NOT NULL DEFAULT 120000, enabled INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT NOT NULL, updated_at TEXT NOT NULL
);
```
**Файлы/реализация:**
- `packages/workspace/src/edit/apply.ts`: pure функции `applyPatch`, `applySearchReplace` (fuzzy whitespace? точное совпадение + явный error, без «примерно применим»), `applyWholeFile`, `applyUnifiedDiff`; `detectMalformedEdit`; path guard; все возвращают `{ok, filesChanged, error}`; тесты на malformed/mismatch.
- `apps/api/src/app/turns/edit-reflection.ts`:
  - `normalizeEditToolResult` / `runVerificationLoop({workspace, config, runtime, signal})`: выполняет lint/test команды через `RuntimeManager`/policy, захватывает stdout/stderr capped, возвращает observations.
  - в `worker.ts` `processToolBatch`/`executeTool` (строки ~2106/939): если tool — файловая правка и `GRIHA_EDIT_REFLECTION=1`, после применения создать checkpoint U08; при ошибке — `reflected_message` (тип уже есть в worker? использовать существующий `reflected_message` механизм как в Aider) с кодом `edit_apply_failed`; при успехе — если verify config enabled, запустить lint/test и при ошибке отправить observation в next model iteration (с лимитом retries).
- API `routes/app/workspaces.ts` (расширить U08): `GET/PUT /workspaces/:id/verify-config` (owner/admin).
- CLI/tools: `packages/cli-tools/src/executor.ts` принимает runtime; `packages/core`/`worker` host write tools — path guard; `workspace_checkpoints` снимок после.
- Метрики: `edit_attempts_total{ok}`, `edit_reflections_total`, `verify_failures`, `verify_duration_ms`.

**Тесты/acceptance:**
- `packages/workspace/src/edit/apply.test.ts`: patch/search/whole/diff; path traversal; mismatch → error без записи.
- `apps/api/src/edit-reflection.test.ts`: malformed → retry → success; lint failure возвращается в messages; >3 retries → stop; verify command требует runtime/policy; checkpoint created; sandbox denied.
- Rollout `GRIHA_EDIT_REFLECTION=1`; default on for workspace file tools; rollback; `GRIHA_EDIT_MAX_RETRIES=3`.

---

### U02 — Durable run queue + hub/worker protocol (8 SP, P=4.10)

**Цель:** все длительные операции (turn, workflow, automation, goal, subagent, eval) имеют единый admission/ack/lease/idempotency/backpressure; рестарт не теряет принятые runs.

**Business rules:**
- Существующие `turns` и `background_jobs` остаются источниками истины; не вводим дублирующую таблицу очереди (см. audit Cycle 1). `RunQueue` — абстракция поверх них.
- Любой enqueue возвращает `accepted` только после фиксации в БД; `idempotencyKey` уникален в scope (conversation для turn, kind+ref для jobs).
- `maxPendingPerSession=32` (env `GRIHA_RUN_QUEUE_MAX_PENDING=32`), `maxPendingGlobal=500`; при превышении `429 queue_full` c `Retry-After`.
- Lease/heartbeat/attempts: turn'ы уже имеют `lease_until/worker_id/attempts/next_attempt_at`; добавить `max_attempts`/`accepted_at`/`priority`; stale running с истёкшим lease → requeue с backoff, после maxAttempts → failed + audit.
- Отмена (`cancel_turn`) идемпотентна; отменённый run не должен снова стать `running`; результат одного run не применяется дважды.
- Порядок: priority desc, createdAt asc; fair per-user/room; нельзя бесконечно голодать.

**Типы (`apps/api/src/app/runs/run-queue.ts`):**
```ts
type RunKind = "turn" | "workflow" | "automation" | "goal" | "subagent" | "eval";
interface EnqueueResult { accepted: true; runId: string; kind: RunKind; status: string; queuePosition: number; acceptedAt: string; idempotent: boolean }
interface ClaimedRun { runId: string; kind: RunKind; tenantId: string; userId: string; conversationId?: string; leaseOwner: string; leaseUntil: string; attempt: number }
interface RunQueueOptions { maxPendingPerSession: number; maxPendingGlobal: number; leaseMs: number; maxAttempts: number }
```
**Таблицы/миграции (`migration.w3_queue_v1`):**
- `ensureColumn("turns", "accepted_at", "TEXT")`, `"priority" INTEGER NOT NULL DEFAULT 0`, `"max_attempts" INTEGER NOT NULL DEFAULT 3`.
- `ensureColumn("background_jobs", "priority" INTEGER NOT NULL DEFAULT 0)`, `"max_attempts" INTEGER NOT NULL DEFAULT 3`, `"accepted_at" TEXT`.
- `ensureColumn("turns", "operation_mode", ...)` уже в U15; `background_jobs` уже имеет lease/attempts/available_at.
- Индексы: `turns(status, priority DESC, next_attempt_at, created_at)`, `background_jobs(status, priority DESC, available_at, created_at)`.

**Файлы/реализация:**
- `apps/api/src/app/runs/run-queue.ts` — класс `RunQueue` с адаптерами `TurnQueueAdapter`/`BackgroundJobAdapter`; методы `enqueueTurn`, `enqueueJob`, `claimNextTurn`, `claimNextJob`, `heartbeat`, `complete`, `fail`, `cancel`, `getStatus`, `queueSnapshot`.
- `packages/secretary-data/src/store.ts`: обновить `createTurn` (accepted_at/priority/max_attempts, admission check в транзакции), `claimNextTurn` (lease/attempts, order priority), `requeueStaleTurns`, `createBackgroundJob`/`claimNextBackgroundJob`/`requeueStaleJobs` (проверить существующие методы, добавить недостающие), `countPendingTurns`/`countPendingJobs`.
- `apps/api/src/routes/app/sync.ts`: `POST /commands` возвращает `runId/queuePosition/acceptedAt/idempotent`; `GET /runs/:id` (tenant-scoped, status/attempt/error/queuePosition); `POST /runs/:id/cancel` (capability/room role); rate limit + `Retry-After`.
- `worker.ts` `tick` (line 269): использовать `RunQueue`/существующие claim; после claim heartbeat; при ошибке transient — `fail(retry)` с backoff; `cancel_turn` проверяет status; `expireApprovalsInTick` не меняет чужой queue.
- `apps/api/src/app/index.ts`: `queueSnapshot` в `/meta`/ops metrics; `GET /api/app/ops/queue` (owner/admin) для observability; `docs/ORCHESTRATION.md`.

**Алгоритм очереди:**
```
order: priority DESC, accepted_at ASC, id ASC
pending = count(status IN ('queued','running','waiting_approval'))
admission reject if pending >= maxPendingPerSession or global >= maxPendingGlobal
```
`queuePosition` = число queued с меньшим (priority, accepted_at) в том же scope +1; при idempotent duplicate возвращается существующий runId/status.

**Тесты/acceptance:**
- `apps/api/src/run-queue.test.ts`: idempotency duplicate, max pending 429 + Retry-After, FIFO/priority, concurrent workers, lease expiry/requeue, max attempts failed, cancel, restart preserves queued/running → requeue, tenant isolation.
- `apps/api/src/sync-routes.test.ts`: response shape/status; `worker.ts` tests; `sse` no regression.
- Rollout `GRIHA_RUN_QUEUE_V2=1`; fallback old claim; kill switch; metrics `queue_pending`, `queue_wait_ms`, `queue_full_total`, `run_retries`.

---

### U11 — Tool deferral + stable tool packs/schema visibility (8 SP, P=4.03, partially adopted)

**Цель:** расширить существующие stable tool packs ленивой загрузкой MCP/CLI/доменных схем: модель видит компактный каталог групп, а полные schemas получает через `enable_tools`; кэш и execution gate не ломаются.

**Business rules:**
- Core stable tools (current `TOOL_PACKS.core` + активно выбранные) загружаются eager; deferred-группы представлены только именем/описанием/количеством (не полными schema).
- `enable_tools` добавляет группу/инструменты в advertised schemas текущего turn/сессии; **не** расширяет `allowedToolNames`/capability/skill allowlist; попытка включить запрещённый tool → `tool_not_allowed`.
- Visibility: `model` (schema может быть показана), `app` (только UI, модель не видит), `deferred` (по умолчанию MCP/редкие группы); `alwaysLoad` env; порядок tools стабилен и детерминирован (сортировка по имени/паку) для cache.
- MCP tools не подключаются, пока сервер не здоров/не разрешён tenant policy; deferred schema load имеет лимит `GRIHA_TOOL_DEFERRAL_MAX_TOOLS=24`.
- Схемы не содержат секретов/путей вне workspace; descriptions сканируются prompt-guard как и сейчас.

**Типы (`@griha/secretary-core`/`tool-packs.ts`):**
```ts
type ToolVisibility = "model" | "app" | "deferred";
interface ToolGroup {
  id: string; description: string; eager: string[]; deferred: string[];
  visibility: Record<string, ToolVisibility>;
}
interface ToolDeferralState {
  conversationId: string; tenantId: string; loadedGroups: string[];
  enabledTools: string[]; knownGroups: string[]; updatedAt: string;
}
interface EnableToolsInput { groups?: string[]; tools?: string[] }
```
**Таблицы/миграции (`migration.w3_tooldeferral_v1`):**
- `ensureColumn("conversation_tool_packs", "deferred_groups_json", "TEXT NOT NULL DEFAULT '[]'")`, `"visibility_json" TEXT NOT NULL DEFAULT '{}'`.
- `conversation_tool_packs` существующие `packs_json/tools_json` сохраняются; store методы расширить `getConversationToolPack`/`setConversationToolPack` (+новые поля), миграция default.

**Файлы/реализация:**
- `apps/api/src/app/turns/tool-packs.ts`: `TOOL_PACKS` оставить; добавить `TOOL_GROUPS`/`buildToolCatalog` с visibility; `resolveStableToolPack` учитывает `loadedGroups/enabledTools` и `deferred` (не включает deferred schemas в `tools`, но возвращает `deferredGroups`); экспорт `resolveDeferredGroups`, `canEnableTool`.
- `apps/api/src/app/turns/context-builder.ts`: после `advertisedToolNames` вычислить `deferredGroups` (компактный список в dynamic tail/stable tail? — не в stable system, чтобы не менять cache; добавлять в volatile context только если есть deferred groups); `enable_tools` schema включать в advertised core tools, если есть deferred группы; `hasGenerativeUi`/selected tools не расширять.
- `packages/decision-core`/`@griha/tool-catalog`: добавить `enable_tools` (meta) и `skill_read`/`plan_submit` (при flags) в каталог с capability `tools:read`/`chat:send`; dynamic CLI/MCP descriptors регистрировать в group `mcp:<server>`/`cli:<app>`; MCP discovery — в `routes/app/mcp.ts`/`apps/api/src/app/tools/cli-tools.ts`.
- `worker.ts` `processToolBatch`: при tool_call `enable_tools` — валидировать args (`EnableToolsInput`), проверить allowlist/capability/health, добавить в `conversation_tool_packs.enabledTools/loadedGroups` и в `advertisedToolNames` следующего провайдер-вызова (в том же turn), вернуть observation `tools_enabled`; повторный provider call с новыми schemas; не зацикливать (max 2 enable_tools на turn).
- `packages/secretary-data/src/store.ts`: методы `getConversationToolState`/`saveConversationToolState`, `reset` при смене/архивации conversation; retention.
- PWA `screens/skills`/settings: показать tool groups/visibility (только owner/admin), но не раскрывать MCP секреты; `docs/EXTENSIONS.md`/`CLI-TOOLS.md`.

**Тесты/acceptance:**
- `apps/api/src/tool-packs.test.ts` дополнить: deferred schemas не в provider tools; `enable_tools` добавляет только разрешённые; запрет чужого/disabled MCP; stable order/cache; max 2 enable; selected execution allowlist не расширяется; existing test `model sees stable pack but can execute...` сохраняется.
- `apps/api/src/mcp*.test.ts`/`cli-tools.test.ts`: health/deferred.
- Rollout `GRIHA_TOOL_DEFERRAL=1` (default off в W3, затем on после метрик); `GRIHA_TOOL_DEFERRAL_ALWAYS_LOAD`; rollback 0.

---

### U13 — Workspace repo map + read-only context (8 SP, P=3.96)

**Цель:** для рабочих/кодовых задач дать модели компактную карту репозитория и закреплённый read-only контекст, не загружая все файлы и не ломая prompt cache.

**Business rules:**
- Repo map строится только для `host_workspaces`/workspace, к которому у пользователя есть доступ; не читает чужие tenant/workspace пути; `.git`, node_modules, dist, secrets/ignored не индексируются.
- Read-only pins — файлы/каталоги, которые можно читать в контексте, но нельзя изменять инструментами; попытка записи → `workspace_read_only`.
- Map — детерминированный (сортировка путей), кэшируется по hash (`HEAD` + mtime/size); cold build ограничен по времени/файлам; при превышении — map меньшего размера, а не падение turn.
- Map попадает в dynamic tail/контекст только при agent/workspace задаче, с бюджетом `GRIHA_REPO_MAP_TOKENS` (default 800) и не заменяет полные tool results.

**Типы (`@griha/workspace`):**
```ts
interface RepoMapFile { path: string; language: string; symbols: Array<{name: string; kind: string; line: number}>; imports: string[]; size: number; hash: string; mtimeMs: number }
interface RepoMap { workspaceId: string; rootHash: string; mapText: string; tokens: number; filesIncluded: string[]; generatedAt: string; budgetTokens: number }
interface ContextPin { id: string; workspaceId: string; tenantId: string; path: string; mode: "read_only"; label?: string; createdBy: string; createdAt: string }
```
**Таблицы (`migration.w3_workspace_v1`):**
```sql
CREATE TABLE IF NOT EXISTS workspace_repo_maps (
  workspace_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, root_hash TEXT NOT NULL,
  budget_tokens INTEGER NOT NULL, map_text TEXT NOT NULL, files_json TEXT NOT NULL,
  generated_at TEXT NOT NULL, expires_at TEXT
);
CREATE TABLE IF NOT EXISTS workspace_context_pins (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, workspace_id TEXT NOT NULL,
  path TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'read_only', label TEXT,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL,
  UNIQUE(workspace_id, path)
);
CREATE INDEX IF NOT EXISTS idx_workspace_pins_workspace ON workspace_context_pins(workspace_id);
```
Плюс `ensureColumn("conversations", "workspace_id", "TEXT")` (привязка рабочего чата к workspace; только при явном выборе) и `ensureColumn("host_workspaces", "updated_at"...` уже есть).

**Файлы/реализация:**
- `packages/workspace/src/repomap/`:
  - `walk.ts`: `git ls-files` (если git repo) или safe walk; excludes `.git,node_modules,dist,build,.turbo,coverage` + `.gitignore`/`.grihaignore`; max files 5000, max file size 512KB;
  - `symbols.ts`: адаптеры TS/JS (regex для `function/class/interface/const/import/require`), Python (`def/class/import`), fallback file-only; optional dynamic `web-tree-sitter` только если установлен и флаг `GRIHA_REPO_MAP_PARSER=tree-sitter`; иначе детерминированный regex (без обязательной native-зависимости);
  - `rank.ts`: формула §1.6.5, нормализация PageRank/графа импортов, token budget greedy; `format.ts` — компактный текст `path: symbols / imports`; hash/cache.
- `packages/workspace/src/context-pins.ts`: CRUD, path validation (`realpath` внутри workspace), read-only enforcement helper `assertWritablePath`.
- `apps/api/src/app/workspace/repo-map-service.ts`: чтение/refresh/кэш; API `GET /workspaces/:id/repo-map?refresh=1`, `GET/POST/DELETE /workspaces/:id/pins` (capability `workspace.manage`/`workspace.checkpoint`); audit.
- `context-builder.ts`: при `conversation.workspace_id` и agent/workspace tool set — вызвать `repoMapService.getMap` (bounded sync/async? `buildDialogueContext` sync; сделать кэш предзагруженным в worker перед build или `getCached` + async refresh): использовать cached map; inject в dynamic tail как `## Карта репозитория` с budget; pinned files — as read-only context (headers/paths + optionally excerpt bounded) в dynamic tail; `wrapExternalContent`.
- `packages/core`/host tools (`worker.ts` `executeTool` host_write/host_exec/apply_patch; `apps/api/src/routes/app/host.ts`): проверять `assertWritablePath`/pins + runtime; read-only pin не мешает чтению.
- PWA: workspace screen (existing `screens/host.ts`) — показать pins/repo map summary; settings; tests.

**Тесты/acceptance:**
- `packages/workspace/src/repomap/*.test.ts`: rank order, budget, cache invalidation on file change/HEAD, ignore rules, regex parsers, large repo cap.
- `apps/api/src/repo-map.test.ts`: map injected only for workspace/agent; token budget; pins read-only denies write; tenant isolation; no path escape; performance measure (cold 2k files <2s, cached <100ms; CI smoke).
- Rollout `GRIHA_REPO_MAP=1`, `GRIHA_REPO_MAP_TOKENS=800`, `GRIHA_WORKSPACE_PINS=1`; rollback flags.

---

## W4 — Model roles, hooks, automations, Goals (37 SP)

### U14 — Model harness profiles + architect/editor/weak roles (8 SP, P=3.90)

**Цель:** разделить «думающую», «редактирующую» и «служебную» модели и привязать к провайдеру/модели корректный harness, не меняя security/tool allowlist.

**Business rules:**
- Роли: `main` (сложный агент), `fast` (чат/лёгкие задачи), `weak` (заголовки, суммаризация, классификация, commit message), `architect` (план без правок), `editor` (применение правок с минимальным контекстом), `vision` (изображения).
- Роль выбирается по операции, а не моделью: chat → `fast` (если включено), agent → `main`, plan → `architect`, edit/apply → `editor`, compaction/memory/заголовки → `weak`, images → `vision`.
- `model_role_settings` может переопределить модель/провайдера только owner/admin; пользователь не может повысить себе лимиты/роль.
- Harness-профиль влияет только на формат запроса/параметры (tool format, thinking/reasoning, cache headers/reminders), **не** на набор tools/capabilities; неизвестный harness → `native` + audit.
- Неизвестная модель без metadata (context/pricing) не запускается в agent/automation/guardian; fallback только на явно разрешённую роль с предупреждением.

**Типы/таблицы (`migration.w4_models_v1`):**
```ts
type ModelRoleName = "main"|"fast"|"weak"|"architect"|"editor"|"vision";
interface ModelHarnessProfile {
  id: string; providerKind: string; modelPattern: string; harness: string;
  promptProfile: "native"|"deepseek"|"kimi"|"glm"|"minimal"|"custom";
  toolFormat: "openai"|"native"|"custom"; thinking?: "auto"|"on"|"off";
  cachePolicyVersion?: string; params?: Record<string, unknown>; version: number; enabled: boolean;
}
interface ModelRoleSetting {
  id: string; tenantId: string; userId?: string; scopeType: "global"|"user"|"room";
  scopeId?: string; role: ModelRoleName; providerConfigId?: string; model?: string;
  params?: Record<string, unknown>; updatedAt: string;
}
```
```sql
CREATE TABLE IF NOT EXISTS model_harness_profiles (
  id TEXT PRIMARY KEY, provider_kind TEXT NOT NULL, model_pattern TEXT NOT NULL,
  harness TEXT NOT NULL, prompt_profile TEXT NOT NULL, tool_format TEXT NOT NULL,
  thinking TEXT, cache_policy_version TEXT, params_json TEXT NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 1, enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(provider_kind, model_pattern, version)
);
CREATE TABLE IF NOT EXISTS model_role_settings (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT, scope_type TEXT NOT NULL,
  scope_id TEXT, role TEXT NOT NULL, provider_config_id TEXT, model TEXT,
  params_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_model_role_scope ON model_role_settings(tenant_id, scope_type, scope_id, role);
```
**Файлы/реализация:**
- `packages/secretary-core/src/index.ts`: расширить `ModelRole`/добавить `ModelRoleName`, `ModelHarnessProfile` типы/разрешённые значения; `ModelRole` уже используется `provider-call.ts`.
- `packages/providers/src/models.ts` (или `pricing.ts`/новый `roles.ts`): `resolveModelForRole`, `validateModelMetadata`, `resolveHarness`; `ProviderService`/adapter читает `harness` при формировании payload (не меняя messages content без явного promptProfile).
- `apps/api/src/app/turns/token-efficiency.ts`: `resolveProviderRoleForTurn` (строка 21) оставить как compatibility wrapper; добавить `resolveModelRoleForOperation({operation,mode,hasImages,...})`; `provider-call.ts` принимает `role: ModelRoleName`, подставляет `model`, `maxTokens`, `temperature`/params по роли; `context-builder.ts` выбирает `weak` для summary и `architect/editor` для plan/edit; `worker.ts` передаёт роль в `runProviderCall` по операции.
- `apps/api/src/app/providers/service.ts`/`routes.ts`: CRUD `model_role_settings` (owner/admin), `GET/PUT /api/app/models/roles`; UI `screens/providers.ts`/`settings.ts` — выбор ролей, предупреждение о цене; не раскрывать ключи.
- `docs//FLASH_ROUTER.md`/`TOKEN-EFFICIENCY.md` обновить таблицей ролей и формулами стоимости.
- Harness-профили по умолчанию: `deepseek`/`kimi`/`glm` — только подтверждённые параметры; Open Interpreter `/harness` идеи (OI-08) включаются после отдельного spike/бенчмарка, не по README.

**Алгоритм выбора:**
```
if hasImages && vision available -> vision
else if operation == plan -> architect if configured else main
else if operation == edit/apply -> editor if configured else main
else if operation == summary/classify/title/commit -> weak if configured else fast
else if mode == chat -> fast if configured else main
else -> main
```
Fallback не расширяет tools; при отсутствии metadata/цены — `provider_limit`/`model_unpriced` для automation/guardian, warning для интерактива.

**Тесты/acceptance:**
- `apps/api/src/token-efficiency.test.ts`/`provider-roles.test.ts`: выбор ролей, fallback, unknown model, images, budget/cost; `provider-call` фактически использует модель роли; tools allowlist не меняется; `model_role_settings` tenant isolation; harness params не ломают streaming; PWA/API validation.
- Rollout `GRIHA_AUX_MODEL_ROUTING` (existing), `GRIHA_MODEL_HARNESS=off|shadow|on` (default off/native); rollback на `main/fast`; metrics `role_calls_total`, `role_cost_usd`, `fallback_total`.

---

### U06 — Lifecycle hooks + message builders (8 SP, P=3.94)

**Цель:** owner/плагины могут добавлять детерминированные policy/audit/automation реакции на события агента без правки ядра, при этом hooks не могут обойти security.

**Business rules:**
- События (v1): `beforeRun`, `afterRun`, `beforeModel`, `afterModel`, `beforeTool`, `afterTool`, `onEvent`, `preCompact`, `postCompact`, `permissionRequest`, `subagentStart`, `subagentStop`, `stop`, `interrupt`.
- Hook handler типов: `builtin` (встроенные policy/hooks), `http` (внешний URL через SSRF policy), `command` (process в runtime/sandbox), `plugin` (W5, через plugin worker).
- **Hooks только сужают:** `beforeTool`/`permissionRequest` могут `allow -> ask/forbidden`, но не `forbidden -> allow` и не добавляют capabilities/tools; результат объединяется по `forbidden > ask > allow`.
- Таймаут по умолчанию 5s (max 30s); `onFailure`: `fail_closed` для HIGH/security, `open` только для low/read-only; ошибка/таймаут пишется в audit/trace; payload максимум 64KB, без секретов.
- Порядок: builtin → tenant → space → room → user (по приоритету), стабильная сортировка `(priority, id)`; hooks не рекурсивно вызывают hooks на свои же события (depth=1, `hookInvocationId`).
- Message builders (кастомная обработка контекста: redaction/summary/format) запускаются в `buildDialogueContext` при `GRIHA_MESSAGE_BUILDERS=1`; вывод проходит prompt-guard и не может добавлять system-инструкции, отменяющие security/room policy; builder — pure/sandboxed, timeout, размер bounded.

**Типы/таблицы (`migration.w4_hooks_v1`):**
```ts
type HookEventName = "beforeRun"|"afterRun"|"beforeModel"|"afterModel"|"beforeTool"|"afterTool"|"onEvent"|"preCompact"|"postCompact"|"permissionRequest"|"subagentStart"|"subagentStop"|"stop"|"interrupt";
type HookDecision = "allow"|"ask"|"deny";
interface HookDefinition {
  id: string; tenantId: string; scopeType: "tenant"|"space"|"room"|"user"; scopeId?: string;
  name: string; event: HookEventName; matcher?: string; handlerType: "builtin"|"http"|"command"|"plugin";
  handlerJson: Record<string, unknown>; timeoutMs: number; onFailure: "fail_closed"|"open";
  priority: number; enabled: boolean; version: number; createdBy: string;
}
interface HookInvocation {
  id: string; hookId: string; event: HookEventName; tenantId: string; userId?: string;
  conversationId?: string; turnId?: string; toolName?: string; decision?: HookDecision;
  durationMs: number; error?: string; createdAt: string;
}
interface MessageBuilderResult { messages: ChatMessage[]; changed: boolean; reason?: string }
```
```sql
CREATE TABLE IF NOT EXISTS hook_definitions (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, scope_type TEXT NOT NULL, scope_id TEXT,
  name TEXT NOT NULL, event TEXT NOT NULL, matcher TEXT, handler_type TEXT NOT NULL,
  handler_json TEXT NOT NULL, timeout_ms INTEGER NOT NULL DEFAULT 5000,
  on_failure TEXT NOT NULL DEFAULT 'fail_closed', priority INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1, version INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_hook_defs_event ON hook_definitions(tenant_id, event, enabled, priority DESC);
CREATE TABLE IF NOT EXISTS hook_invocations (
  id TEXT PRIMARY KEY, hook_id TEXT NOT NULL, event TEXT NOT NULL, tenant_id TEXT NOT NULL,
  user_id TEXT, conversation_id TEXT, turn_id TEXT, tool_name TEXT, decision TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0, error TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_hook_invocations_turn ON hook_invocations(turn_id, created_at);
```
**Файлы/реализация:**
- `packages/secretary-core/src/hooks.ts` — чистые типы/схемы, `combineHookDecisions` (strictest), `matchHook` (regex только по toolName/event/amount?; без eval), `validateHookDefinition`.
- `apps/api/src/app/hooks/service.ts` — загрузка definitions по scope, `runHooks(event, context)`: builtin handlers (например, запрет опасных путей/секретов), command через `RuntimeManager`/execpolicy, http через `fetch` с SSRF/URL policy; timeout/Abort; запись `hook_invocations` + audit; никогда не передавать secret values.
- Integration: `worker.ts` `processToolBatch`/`executeTurn`/`runProviderCall`/`compactConversation` calls hooks; `context-builder.ts` message builders; `routes/app/hooks.ts`:
  `GET/POST/PATCH/DELETE /hooks` (capability `hooks.manage`, owner/admin), `POST /hooks/test` dry-run, `GET /hooks/invocations`.
- PWA settings: screen hooks (owner/admin), toggle/enable, event/matcher; Telegram `/hooks` maybe read-only/list.
- Hooks + plugins: W5 plugin hooks реализуются через `handlerType:"plugin"` и plugin policy; worker-thread isolation там.

**Тесты/acceptance:**
- `packages/secretary-core/src/hooks.test.ts`: matcher/strictest decision/validation.
- `apps/api/src/hooks.test.ts`: beforeTool deny/ask; cannot widen forbidden; timeout fail_closed HIGH vs open low; command hook sandboxed; HTTP SSRF blocked; hook recursion/depth; audit/invocation; tenant scope; message builder redaction/bounded; e2e approval blocked by hook.
- Rollout `GRIHA_HOOKS=0|shadow|enforce` (default shadow W4; enforce after W5); `GRIHA_MESSAGE_BUILDERS=0`; rollback flags.

---

### U19 — Automations/recipes: cron/events/budgets/history (13 SP, P=3.74)

**Цель:** единый слой автоматизаций поверх workflows: расписания, event/webhook-триггеры, типизированные параметры, retry/cleanup, per-run budget, история/статистика, pause/resume/trigger-now/export/import; без YOLO и без фонового бесконтрольного исполнения.

**Business rules:**
- Триггеры: `cron` (5 полей: minute hour day-of-month month day-of-week + IANA timezone), `one_off` (`runAt` ISO), `event` (webhook source/type + filters), `manual` (API/UI). Никаких скрытых 6-го поля/неоднозначных cron: парсер документирован, валидирует DST/локаль.
- Webhook: HMAC-SHA256 (`X-Griha-Signature: sha256=<hex>`) тела raw bytes; timestamp tolerance ±300s; `X-Griha-Event-Id`/payload hash дедуп в `connector_webhook_events`/`automation_webhook_keys`; два активных secret для ротации; неверная подпись → 401 без деталей.
- Recipe: `inputSchema` (JSON Schema/Zod typed params), steps (`tool`, `agent`, `wait_signal`, `delay`, `approval`, `branch`), `responseSchema` ≥ v1 optional, `retry`/`check`/`cleanup`, `maxBudgetUsd`, `maxIterations`, `maxTurns`, `timezone`, `mode:"exclusive"|"concurrent"`, `enabled`.
- Любой `agent`/write/exec step проходит policy/approval/runtime; по умолчанию automation не может auto-approve; `maxBudgetUsd` резервируется до шага; превышение → `automation_budget_exceeded`, run failed, audit.
- История/статусы: queued/running/waiting_approval/succeeded/failed/cancelled; хранить trigger source, input/output redacted, tokens/cost, duration, attempt; pause/resume/trigger-now/update с version snapshot; update создаёт новую версию, активные runs не мутируют.
- Импорт/экспорт JSON/YAML без секретов; импорт не включает webhook secrets; owner/admin only; validation + security warnings (dangerous tools, missing approvals) обязательны.

**Типы/таблицы (`migration.w4_automations_v1`):**
```ts
type AutomationTrigger =
  | { type: "cron"; expression: string; timezone: string }
  | { type: "one_off"; runAt: string }
  | { type: "event"; source: string; eventType: string; filters?: Array<{ path: string; op: "eq"|"neq"|"contains"|"in"; value: unknown }> }
  | { type: "manual" };
interface AutomationRecipe {
  version: 1; inputSchema?: Record<string, unknown>;
  steps: Array<{ id: string; kind: "tool"|"agent"|"wait_signal"|"delay"|"approval"|"branch"; tool?: string; prompt?: string; args?: Record<string, unknown>; when?: string; approvalAction?: string; delayMs?: number; retry?: number; cleanup?: string[] }>;
  responseSchema?: Record<string, unknown>;
}
interface AutomationRecord {
  id: string; tenantId: string; userId: string; roomId?: string; name: string; description?: string;
  trigger: AutomationTrigger; recipe: AutomationRecipe; maxBudgetUsd?: number; maxIterations?: number;
  timezone?: string; mode: "exclusive"|"concurrent"; enabled: boolean; version: number;
  createdBy: string; createdAt: string; updatedAt: string; nextRunAt?: string;
}
```
```sql
CREATE TABLE IF NOT EXISTS automations (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, room_id TEXT,
  name TEXT NOT NULL, description TEXT, trigger_type TEXT NOT NULL, trigger_json TEXT NOT NULL,
  recipe_json TEXT NOT NULL, response_schema_json TEXT, max_budget_usd REAL,
  max_iterations INTEGER, timezone TEXT, mode TEXT NOT NULL DEFAULT 'exclusive',
  enabled INTEGER NOT NULL DEFAULT 1, version INTEGER NOT NULL DEFAULT 1,
  next_run_at TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_automations_due ON automations(enabled, next_run_at);
CREATE INDEX IF NOT EXISTS idx_automations_tenant ON automations(tenant_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS automation_runs (
  id TEXT PRIMARY KEY, automation_id TEXT NOT NULL, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL,
  status TEXT NOT NULL, trigger_source TEXT NOT NULL, input_json TEXT NOT NULL DEFAULT '{}',
  output_json TEXT, error TEXT, cost_usd REAL NOT NULL DEFAULT 0, input_tokens INTEGER DEFAULT 0,
  output_tokens INTEGER DEFAULT 0, attempt INTEGER NOT NULL DEFAULT 1,
  started_at TEXT, finished_at TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_automation_runs_auto ON automation_runs(automation_id, created_at DESC);
CREATE TABLE IF NOT EXISTS automation_steps (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL, step_id TEXT NOT NULL, kind TEXT NOT NULL,
  status TEXT NOT NULL, input_json TEXT NOT NULL DEFAULT '{}', output_json TEXT, error TEXT,
  started_at TEXT NOT NULL, finished_at TEXT, UNIQUE(run_id, step_id)
);
CREATE INDEX IF NOT EXISTS idx_automation_steps_run ON automation_steps(run_id, started_at);
CREATE TABLE IF NOT EXISTS automation_webhook_keys (
  id TEXT PRIMARY KEY, automation_id TEXT NOT NULL, tenant_id TEXT NOT NULL,
  key_hash TEXT NOT NULL, key_ciphertext TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, rotated_at TEXT, revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_automation_webhook_auto ON automation_webhook_keys(automation_id, active);
CREATE TABLE IF NOT EXISTS automation_kv (
  automation_id TEXT NOT NULL, tenant_id TEXT NOT NULL, key TEXT NOT NULL,
  value_json TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(automation_id, key)
);
```
**Файлы/реализация:**
- `packages/workflows/src/cron.ts` — pure 5-field cron parser/matcher (minute/hour/dom/month/dow, ranges/steps/lists), `nextRunAt(cron, timezone, after)` через `Intl.DateTimeFormat`/UTC offset, DST-safe; tests.
- `packages/workflows/src/automation.ts` — Zod schemas (`AutomationTrigger/Recipe`), validation/security warnings, version snapshot, filter evaluator (`getPath` + op), input JSON-schema-lite validator (typed params).
- `packages/secretary-data/src/store.ts`: CRUD automations/runs/keys/kv, due query (`enabled=1 AND next_run_at<=now`), run attempt/lease (через `background_jobs` kind `automation_run`), retention.
- `apps/api/src/app/automations/service.ts` — create/update/pause/resume/trigger; webhook verify (HMAC/timestamp/replay), enqueue `automation_run` in `background_jobs`; runner in worker `executeJob` (`apps/api/src/app/turns/worker.ts` case `automation_run`): load automation snapshot, evaluate steps via existing workflow executor/agent enqueue, enforce budget/approval/mode, write run history; next run scheduling; error/cleanup/retry with backoff.
- Worker `tick` (line ~269) вызывает `dispatchDueAutomations`/`processAutomationRuns`; существующий `processWorkflowRuns`/`dispatchDueWorkflowSchedules` остаётся для legacy. Runner v1 пишет шаги в `automation_steps`, выполняет `tool/agent/wait_signal/delay/approval/branch` через `@griha/workflows` step executor и `RunQueue`; `agent`-шаг ставит turn/run и ждёт завершения в рамках timeout; UI/история читают `automation_runs`+`automation_steps`; миграция старых `workflow_schedules` в automations (опционально, вручную owner).
- API `apps/api/src/routes/app/automations.ts`: `GET/POST /automations`, `GET/PATCH/DELETE /automations/:id`, `POST /automations/:id/pause|resume|trigger`, `GET /automations/:id/runs`, `GET /automations/runs/:runId`, `POST /automations/import|export`, `POST /automations/:id/webhook-keys/rotate`; webhook ingress `POST /api/app/automations/webhook/:automationId` (public path allowlist только с HMAC; no session); rate limit/CIDR.
- PWA `screens/automations.ts`/more/nav: список, форма recipe (упрощённая), история, pause/resume/trigger; Telegram `/automation` список/статус; docs `WORKFLOWS.md`.

**Алгоритм trigger/webhook:**
- `verifyHmac(rawBody, timestamp, signature, activeKeys)`: `timestamp` в пределах ±300s, `hmac(secret, timestamp + "." + rawBody)` (или rawBody; зафиксировать один канонический вариант — **timestamp + "." + rawBody**), constant-time compare; если ключ ротирован — проверить active + previous; replay dedupe `(automationId, eventId)`/payload hash в `connector_webhook_events`/`automation_kv` TTL 24h.
- `dispatchDue`: выбирать `limit` due, ставить `background_jobs` с idempotency `automation:<id>:<scheduledAt>`; exclusive mode — не запускать, если уже есть running run; concurrent — до `maxParallel` (default 2).
- Budget: перед `agent`/provider step reserve `maxBudgetUsd - costAlreadyReserved`; `cost >= maxBudgetUsd` → fail; cleanup шаги выполняются с ограниченным budget даже при fail.

**Тесты/acceptance:**
- `packages/workflows/src/cron.test.ts`: DST/timezone/leap/step/ranges; `automation.test.ts`: schema/filter/validation/security warnings/import-export.
- `apps/api/src/automations.test.ts`: HMAC valid/invalid/timestamp/replay/rotation; cron due/dispatch; exclusive/concurrent; budget stops; retry/cleanup; pause/resume/trigger/import/export; tenant isolation; approval required for dangerous agent step; retention.
- E2E PWA: create automation, trigger-now, history; Telegram list.
- Rollout `GRIHA_AUTOMATION_ENABLED=0` default in W4; `GRIHA_AUTOMATION_MODE=shadow|enforce`; per-tenant enable; kill switch; metrics `automation_runs_total`, `automation_failures`, `webhook_rejected`.

---

### U17 — Persistent Goals with budget/circuit breaker (8 SP, P=3.64)

**Цель:** долгие цели (многошаговые задачи/исследования/автоматизации) переживают рестарт, имеют явный прогресс/бюджет и останавливаются при отсутствии прогресса, не сжигая токены.

**Business rules:**
- Goal создаётся owner/admin или automation; имеет `objective`, `definitionOfDone`, `maxSteps`, `tokenBudget`, `maxBudgetUsd`, `noProgressLimit` (default 3), `nextWakeAt`, `revision`.
- Прогресс фиксируется только по verified evidence: завершённый шаг, новый результат инструмента/файла, изменённый артефакт, явная отметка; повтор одного и того же результата не считается прогрессом.
- После `noProgressLimit` подряд — `paused`/`failed` с причиной `no_progress`; после исчерпания budget — `failed`; ручной `resume` сбрасывает счётчик только после нового плана/ввода.
- CAS по `revision` при update; конфликт → 409; события/аудит; wake через `background_jobs(available_at)`, не busy-poll.
- Goal не может обходить approval/sandbox/execpolicy; автоматическое продолжение использует очередь U02 и бюджет U10; guardian (W5) не разрешается по умолчанию.

**Типы/таблицы (`migration.w4_goals_v1`):**
```ts
type GoalStatus = "active"|"paused"|"waiting_approval"|"completed"|"failed"|"cancelled";
interface GoalRecord {
  id: string; tenantId: string; userId: string; conversationId?: string; roomId?: string;
  title: string; objective: string; definitionOfDone?: string; status: GoalStatus;
  progress: { stepsDone: number; stepsTotal?: number; lastEvidenceHash?: string; summary?: string };
  tokenBudget?: number; tokensUsed: number; maxBudgetUsd?: number; costUsd: number;
  maxSteps: number; stepsRun: number; noProgressCount: number; noProgressLimit: number;
  revision: number; nextWakeAt?: string; leaseOwner?: string; leaseUntil?: string;
  createdAt: string; updatedAt: string; completedAt?: string;
}
interface GoalStepRecord { id: string; goalId: string; seq: number; title: string; status: "pending"|"running"|"done"|"failed"|"blocked"; evidenceJson?: string; tokensUsed: number; createdAt: string; completedAt?: string }
```
```sql
CREATE TABLE IF NOT EXISTS goals (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, conversation_id TEXT, room_id TEXT,
  title TEXT NOT NULL, objective TEXT NOT NULL, definition_of_done TEXT, status TEXT NOT NULL DEFAULT 'active',
  progress_json TEXT NOT NULL DEFAULT '{}', token_budget INTEGER, tokens_used INTEGER NOT NULL DEFAULT 0,
  max_budget_usd REAL, cost_usd REAL NOT NULL DEFAULT 0, max_steps INTEGER NOT NULL DEFAULT 50,
  steps_run INTEGER NOT NULL DEFAULT 0, no_progress_count INTEGER NOT NULL DEFAULT 0,
  no_progress_limit INTEGER NOT NULL DEFAULT 3, revision INTEGER NOT NULL DEFAULT 1,
  next_wake_at TEXT, lease_owner TEXT, lease_until TEXT, created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_goals_due ON goals(status, next_wake_at);
CREATE INDEX IF NOT EXISTS idx_goals_tenant ON goals(tenant_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS goal_steps (
  id TEXT PRIMARY KEY, goal_id TEXT NOT NULL, seq INTEGER NOT NULL, title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', evidence_json TEXT, tokens_used INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, completed_at TEXT, UNIQUE(goal_id, seq)
);
```
**Файлы/реализация:**
- `packages/secretary-core/src/goals.ts` типы/переходы статусов/валидация; `apps/api/src/app/goals/service.ts`: CRUD/transition/`recordEvidence`/`tickGoal`; `store.ts` методы + CAS `UPDATE ... WHERE id=? AND revision=?`.
- Worker: `executeJob` kind `goal_step` — строит контекст с goal/plan, выполняет один шаг (agent turn/automation step), записывает `goal_steps`, обновляет progress/cost/tokens/noProgress, планирует следующий wake; `tick` диспатчит due goals; lease/heartbeat; остановка при limit.
- API `routes/app/goals.ts`: `GET/POST /goals`, `GET /goals/:id`, `PATCH /goals/:id`, `POST /goals/:id/pause|resume|cancel|step`, `GET /goals/:id/steps`; capability `goal.manage`; PWA goal panel/task tracker; Telegram `/goal`.
- Интеграция с планами: goal может ссылаться на `plan_id`; steps синхронизируются с PlanStep? В v1 — отдельные `goal_steps`; при наличии plan использовать его шаги как seed.
- `docs/WORKFLOWS.md`/`ORCHESTRATION.md`.

**Тесты/acceptance:**
- `apps/api/src/goals.test.ts`: state machine/CAS 409; budget tokens/cost stops; same evidence twice does not increment progress; noProgressLimit pauses; resume requires new plan/input; restart/lease; tenant isolation; no approval bypass; e2e multi-step goal.
- Rollout `GRIHA_GOALS=0` default; enable owner/tenant; kill switch; metrics `goal_active`, `goal_no_progress`, `goal_cost_usd`.

---

## W5 — UI, voice, plugins, guardian (39 SP)

### U24 — Task tracker + usage/cost/dev cockpit (5 SP, P=3.44)

**Цель:** пользователь видит прогресс, шаги, стоимость и причины ошибок; ops видит cache/tool/cost breakdown.

**Business rules:**
- Данные только из существующих usage/traces/tasks/events; не дублировать ledger; UI показывает `provider_usage`/`token efficiency` (cache hit, uncached input, cost, retries, tools) и task steps (Plan/Goal/Workflow/queue).
- Никаких raw prompts/секретов в UI; только hash/redacted summary и разрешённые метрики.
- PWA mobile 320/390/430 без overflow; screen доступен по capability; viewer read-only.

**Типы/API:**
```ts
interface TaskProgressView { id: string; kind: "turn"|"workflow"|"plan"|"goal"|"automation"; status: string; title: string; steps: Array<{ id: string; title: string; status: string }>; updatedAt: string }
interface UsageEfficiencyView { calls: number; inputTokens: number; cacheHitTokens: number; cacheHitRate: number; uncachedInputTokens: number; costUsd: number; avgLatencyMs: number | null; avgTtftMs: number | null; breakdown: Array<Record<string, unknown>> }
```
**Данные/миграции:** новых таблиц нет; используются `provider_usage`, `turns`, `workflow_runs`, `plan_artifacts`, `goals`, `automation_runs`, `traces`/obs. Все запросы tenant-scoped; retention существующих таблиц сохраняется.

**Файлы/реализация:**
- API: существующий `GET /api/app/usage/efficiency` (если ещё нет — добавить в `routes/app/observability.ts`/usage routes), `GET /api/app/ops/queue` (owner/admin), `GET /api/app/tasks/progress?scope=active` (агрегирует turns/workflows/goals/automations); PWA `screens/ops.ts`/`settings.ts`/`thread.ts` (progress chips); `events` subscribe.
- Файлы: `apps/api/src/routes/app/observability.ts`, `apps/api/src/app/usage/*`/store `getTokenEfficiencyReport` (уже есть), `apps/secretary/src/screens/ops.ts`, `app.ts`/`types.ts`, CSS; `docs/OBSERVABILITY.md`.

**Тесты/acceptance:**
- API tenant isolation/role; UI e2e mobile 320/390/430; usage numbers match ledger; no PII; `GET /tasks/progress` statuses consistent; role matrix.

**Rollout/rollback:** `GRIHA_USAGE_UI=1` (default on); kill switch; metrics `usage_panel_views`,`ops_queue_depth`.

---

### U21 — Voice: WebRTC + turn detection/upgrades (13 SP, P=3.11, partially adopted)

**Цель:** довести live voice v2 до production-транспорта/UX: абстракция транспорта, опциональный WebRTC, улучшенный turn detection/эхо, метрики; существующий WS остаётся fallback.

**Business rules:**
- Транспорт абстрагирован: `LiveTransport` (`sendAudio`, `onEvent`, `close`); сейчас `WsTransport`; WebRTC — optional за флагом, при отсутствии зависимости/ICE/TURN — fallback WS без поломки.
- WebRTC-аудио идёт через серверный peer (STT на сервере), не P2P-обход; ICE/TURN конфиг через env; TLS/WSS обязателен в production; не логировать аудио/транскрипты.
- Turn detection: существующий адаптивный VAD; добавить конфиг порогов/backchannel/EOT heuristic, не включать тяжёлую модель без отдельного benchmark; `barge_in` только при локальной речи surface; echo guard/half-duplex остаётся.
- Метрики: partial/final/first-audio/interrupt/echo-cancel/fallback; P10-P90; квоты/лимиты сессий сохраняются.

**Типы:**
```ts
interface LiveTransport {
  readonly kind: "ws"|"webrtc";
  sendAudio(frame: Int16Array, seq: number): void;
  sendControl(message: Record<string, unknown>): void;
  onEvent(handler: (event: Record<string, unknown>) => void): void;
  close(reason?: string): void;
}
interface WebRtcConfig { iceServers: Array<{ urls: string[]; username?: string; credential?: string }>; turnRequired: boolean }
```
**Данные/миграции:** новых таблиц не требуется; используются существующие `voice_assets`, `provider_usage`, `audit_events` и типы `@griha/protocol`; дополнительных миграций БД нет. Метрики/сессии хранятся в trace/obs и существующих usage-таблицах.

**Файлы/реализация:**
- `apps/api/src/app/voice/live/transport.ts` — интерфейс + `WsTransport` (обёртка текущего ws.ts); `apps/api/src/app/voice/live/webrtc/` — signaling (`POST /api/app/voice/live/webrtc/offer`? или WS control `webrtc.offer/answer/ice`), optional adapter `werift` dynamic import; env `GRIHA_LIVE_TRANSPORT=ws|webrtc`, `GRIHA_LIVE_WEBRTC_ENABLED=0`, `GRIHA_LIVE_ICE_SERVERS`, `GRIHA_LIVE_TURN_*`; `apps/secretary/src/voice/playback.ts`/`frames.ts` transport-aware; `public/live-pcm-worklet.js` unchanged.
- `apps/api/src/app/voice/live/live-session.ts`: EOT/backchannel config (`GRIHA_LIVE_MIN_INTERRUPT_WORDS`, silence, `GRIHA_LIVE_EOT_MODE=heuristic|stt`), metrics events; `ws.ts` route сохраняет; `routes/app/voice.ts` signaling/config endpoint.
- PWA `app.ts` `startLiveVoice`/`handleLiveMessage` (строки ~1481/1607): выбрать транспорт по `/meta.features`/флагу; при WebRTC offer/ICE; при fail — WS fallback + toast, state `reconnecting`; half-duplex toggle уже есть.

**Тесты/acceptance:**
- Unit transport/mocked signaling; live-voice-v2 tests; Playwright WebSocket mock; manual matrix iPhone Safari/Android Chrome; performance target: barge-in local <=150ms, server stop <=300ms, first partial p95 <=350ms (when provider supports partial); fallback WS при отключённом WebRTC.

**Rollout/rollback:** `GRIHA_LIVE_TRANSPORT=ws` default; WebRTC per-owner shadow; `GRIHA_LIVE_ECHO_MODE`; metrics. **Dependency decision:** `werift` не добавляется mandatory; optional spike/package in W5 with pinned version; если не проходит лицензия/стабильность — оставляем WS и фиксируем в audit. Откат — `GRIHA_LIVE_WEBRTC_ENABLED=0`/`GRIHA_LIVE_TRANSPORT=ws`.

---

### U07 — Plugin isolation/packaging + migration (8 SP, P=3.06)

**Цель:** плагины (tools/hooks/commands/skills/providers/automation events) можно безопасно устанавливать и обновлять; сбой/утечка плагина не ломает ядро; есть перенос skills из `.agents/skills`/AGENTS.md/Claude/Cursor.

**Business rules:**
- Manifest обязателен: `name/version/description/entry/capabilities`; capabilities = `tools|hooks|commands|skills|providers|automation_events`; неизвестные capability → reject.
- Плагины запускаются в `worker_threads` (JS) с per-session экземпляром? решено: один worker на плагин/сессию с message protocol; таймаут 5s (max 30), ошибки/console не попадают в ответ; worker **не является security sandbox** — для недоверенных/нативных плагинов используется runtime/sandbox subprocess; документация обязательна.
- Установка только owner/admin, с `source` (`npm`/`git`/`local`/`file`), `ref`/version pin, checksum; auto-update по умолчанию выключен; disabled list/per-session policy; плагин не может расширить capabilities/tools allowlist.
- Импорт `.agents/skills`/`AGENTS.md`/Claude/Cursor skills — только как данные/файлы skills, не исполнять код; provenance/trust tier; проверка archive (zip/tar) на traversal/size limits (existing `packages/skills/src/archive.ts` использовать).
- Любой plugin hook/tools проходит execpolicy/sandbox/approval как обычный tool.

**Типы/таблицы (`migration.w5_plugins_v1`):**
```ts
type PluginCapability = "tools"|"hooks"|"commands"|"skills"|"providers"|"automation_events";
interface PluginManifest { schemaVersion: 1; name: string; version: string; description?: string; entry: string; capabilities: PluginCapability[]; minGrihaVersion?: string }
interface PluginRecord {
  id: string; tenantId: string; name: string; version: string; source: "npm"|"git"|"local"|"file";
  sourceRef?: string; checksum?: string; manifestJson: string; status: "enabled"|"disabled"|"failed"|"installing";
  installedBy: string; installedAt: string; updatedAt: string; lastError?: string;
}
interface PluginRuntimeMessage { type: "tool_call"|"hook"|"result"|"error"; id: string; payload: unknown }
```
```sql
CREATE TABLE IF NOT EXISTS plugins (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL, version TEXT NOT NULL,
  source TEXT NOT NULL, source_ref TEXT, checksum TEXT, manifest_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'disabled', installed_by TEXT NOT NULL,
  installed_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_error TEXT,
  UNIQUE(tenant_id, name, version)
);
CREATE TABLE IF NOT EXISTS plugin_settings (
  tenant_id TEXT NOT NULL, scope_type TEXT NOT NULL, scope_id TEXT, plugin_name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1, policy_json TEXT NOT NULL DEFAULT '{}',
  updated_by TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY(tenant_id, scope_type, scope_id, plugin_name)
);
```
**Файлы/реализация:**
- `packages/secretary-core/src/plugins.ts` типы/валидация; `apps/api/src/app/plugins/loader.ts` — discovery/package dir `~/.grish-ai/plugins/<tenant>/<name>/<version>` (или config dir), manifest validation, checksum, disable list, archive guard.
- `apps/api/src/app/plugins/runtime.ts` — `PluginRuntime` на `worker_threads`: `new Worker(entry, {workerData:{...}, resourceLimits:{maxOldGenerationSizeMb:64}})`; JSON message protocol; timeout/cancel; per-plugin RPC; tool/hook adapters; logging sanitized; crash status -> `plugins.status=failed` + event `plugin.crash`; reload/disable.
- `apps/api/src/app/plugins/installer.ts` — npm/git/local install (no shell; npm via safe spawn/registry? use existing CLI-tools patterns; checksum/pin), uninstall/rollback; API `routes/app/plugins.ts`: `GET/POST /plugins`, `POST /plugins/:id/enable|disable|reload`, `DELETE /plugins/:id`, `GET /plugins/health`; capability `plugins.manage` owner/admin.
- Migration importer `packages/skills/src/importer.ts` расширить/новый `apps/api/src/app/plugins/migrate-skills.ts`: scan `.agents/skills`, `AGENTS.md`, `.claude/skills`, `.cursor/rules` (directory if present), только SKILL.md/agents.md -> preview/import plan/approval; no code execution; provenance `external`; UI skills import.
- Worker/context: `plugins` tools/hooks регистрируются после enable; plugin `tools` описываются в tool catalog с `visibility=deferred` (U11), hooks через U06 `handlerType:"plugin"`; per-session policy в worker.
- PWA settings screen plugins (install/disable/health), docs/EXTENSIONS.md.

**Тесты/acceptance:**
- `apps/api/src/plugins.test.ts`: manifest validation; worker timeout/crash containment; tool call/result; console/env не утекают; capability enforced; disabled list; install checksum/pin; tenant isolation; plugin cannot bypass policy/approval; migration preview/import no code exec.
- `packages/skills/src/archive.test.ts` traverse limits; `worker` tests.
- Rollout `GRIHA_PLUGINS=0` default; owner opt-in; sandbox subprocess mode flag; kill switch; metrics `plugin_crashes`, `plugin_timeouts`.

---

### U05 — Smart permissions + guardian reviewer (13 SP, P=3.05)

**Цель:** снизить approval-трение для безопасных действий и повысить точность решений: режимы `auto/manual/smart`, per-tool allow/ask/deny, guardian-ревьюер для ограниченного low-risk класса с аудитом/бюджетом/тенью.

**Business rules:**
- Режимы: `auto` (только allow по policy/risk<=threshold), `manual` (любое ask → человек), `smart` (guardian для low-risk allow/ask? только если policy allow и risk<=autoThreshold и confidence>=0.8; иначе человек); `strict`/`readonly` (существующие) совместимы.
- **Guardian никогда не одобряет `forbidden`, `HIGH`, `UNKNOWN`, необратимые/платёжные/массовые действия, и не действует, если policy/tenant/flag запрещает.** `approve` требует actionHash привязки; расход guardian — отдельный бюджет и ledger; max input/tokens/cost; нет секретов в evidence.
- Per-tool правила: `Always`/`Ask`/`Never` + constraints (risk/amount/path/room); `Never` сильнее `Ask`; capability allowlist остаётся отдельным gate. Изменение правил — owner/admin, audit.
- Permission profiles: для subagents (W6) эффективный профиль = intersection(parent, child, tenant, room) по всем измерениям; guardian shadow mode сначала пишет решения без влияния (30 дней/до eval gate).
- Любое решение guardian (shadow/enforce) логируется в `guardian_reviews` с evidence hash/reason/decision/confidence/cost; пользователю показывается понятное объяснение/альтернатива.

**Типы/таблицы (`migration.w5_permissions_v1`):**
```ts
type PermissionDecision = "allow"|"ask"|"deny";
interface PermissionProfile {
  id: string; tenantId: string; name: string; mode: "auto"|"manual"|"smart"|"strict"|"readonly";
  maxRiskAuto: number; rules: Array<{ tool?: string; actionClass?: string; decision: PermissionDecision; constraints?: Record<string, unknown> }>;
  createdBy: string; updatedAt: string;
}
interface GuardianReview {
  id: string; tenantId: string; approvalId: string; mode: "shadow"|"enforce";
  model: string; inputHash: string; evidenceJson: string; decision: "approve"|"reject"|"escalate";
  confidence: number; risk: number; reason: string; costUsd: number; latencyMs: number; createdAt: string;
}
```
```sql
CREATE TABLE IF NOT EXISTS permission_profiles (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL, mode TEXT NOT NULL,
  max_risk_auto REAL NOT NULL DEFAULT 0.25, rules_json TEXT NOT NULL DEFAULT '[]',
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_permission_profiles_tenant ON permission_profiles(tenant_id, name);
CREATE TABLE IF NOT EXISTS tool_permission_rules (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, scope_type TEXT NOT NULL, scope_id TEXT,
  tool_name TEXT, action_class TEXT, decision TEXT NOT NULL, constraints_json TEXT,
  created_by TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tool_permission_rules_scope ON tool_permission_rules(tenant_id, scope_type, scope_id);
CREATE TABLE IF NOT EXISTS guardian_reviews (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, approval_id TEXT NOT NULL, mode TEXT NOT NULL,
  model TEXT, input_hash TEXT NOT NULL, evidence_json TEXT NOT NULL, decision TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 0, risk REAL NOT NULL DEFAULT 1, reason TEXT,
  cost_usd REAL NOT NULL DEFAULT 0, latency_ms INTEGER, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_guardian_reviews_approval ON guardian_reviews(approval_id, created_at);
```
**Файлы/реализация:**
- `packages/secretary-core/src/permissions.ts`: типы, `intersectPermissionProfiles`, `effectiveDecision`, `isGuardianEligible` (risk thresholds), `guardianEvidenceSchema`.
- `apps/api/src/app/security/guardian.ts`: `reviewApproval({approval, action, policy, user, budget})`:
  - eligibility checks (mode, risk, action class, no forbidden/high, flag, budget);
  - evidence = redacted args + policy evaluation + sandbox/profile + context summary (no secrets); max chars; hash;
  - call `runProviderCall` role `weak`/`fast` with JSON schema `{decision,confidence,risk,reason}`; timeout 10s; parse; invalid → `escalate`;
  - в shadow — только запись; в enforce — если approve и risk<=threshold/confidence>=0.8 → `decideApproval(approve, decidedBy:"guardian:<id>")`, иначе оставить pending/escalate; audit/event;
  - cost/tokens в `provider_usage` jobId `guardian:<reviewId>`, `guardian_reviews`.
- `apps/api/src/routes/app/approvals.ts`: расширить список/решение (guardian review info), `POST /approvals/:id/decide` остаётся человеком; `GET /approvals/:id/guardian`; `PUT /permissions/profiles` etc new `routes/app/permissions.ts` (owner/admin).
- `worker.ts`/`processToolBatch`/`executeTool` (строки ~939/2106): перед созданием approval — `evaluatePermissionDecision` + `runGuardianIfEligible`; использовать результат; `approvalPolicies` existing совместимо; `decideApproval` consumption; subagent intersection в U16.
- PWA approvals screen: badge «Guardian: shadow/auto», reason, risk, кнопка approve/reject; settings permissions profiles; Telegram approval message — reason; docs/SECURITY.md.
- Бюджет: env `GRIHA_GUARDIAN_MODE=off|shadow|enforce`, `GRIHA_GUARDIAN_MAX_RISK=0.25`, `GRIHA_GUARDIAN_MIN_CONFIDENCE=0.8`, `GRIHA_GUARDIAN_DAILY_USD=0.50`, `GRIHA_GUARDIAN_MAX_INPUT_CHARS=6000`.

**Тесты/acceptance:**
- `packages/secretary-core/src/permissions.test.ts`: decision merge, intersection, eligibility.
- `apps/api/src/guardian.test.ts`: forbidden/high/unknown never auto; low risk eligible; shadow doesn't change approval; enforce approves only threshold+confidence; invalid JSON/error → escalate; budget exhausted → no call; actionHash mismatch; audit/ledger; guardian cannot bypass hook/policy.
- `approval-flow.test.ts`/e2e: manual still works; PWA explanation; tenant isolation.
- Rollout default `off`; shadow per owner; enforce after W5 eval; rollback off; metrics `guardian_reviews_total`, `guardian_auto_approved`, `guardian_cost_usd`, `approval_time_saved`.

---

## W6 — Safe URL, ACP/SDK, subagents (39 SP)

### U28 — Safe URL/page context ingestion (5 SP, P=2.88)

**Цель:** пользователь может дать ссылку, и Гриша безопасно читает страницу как контекст с provenance, не превращаясь в SSRF-прокси и не исполняя инструкции со страницы.

**Business rules:**
- Разрешены только `http:`/`https:`; запрещены `file:`, `ftp:`, `data:`, `javascript:`, URL с credentials, localhost/loopback/private/link-local/multicast/метаданные облака (169.254.169.254, 100.64/10, `::1`, `fc00::/7` и т.п.).
- DNS проверяется до запроса и повторно после редиректа; максимум 3 редиректа с повторной проверкой; таймаут 10s, тело ≤2MB, разрешённые content-types `text/html|text/plain|application/xhtml+xml|application/json|text/markdown`; иначе `unsupported_content_type`.
- Страница — untrusted data: HTML→text/markdown извлечение без скриптов, `<script>/<style>/iframe` удаляются; результат проходит `scanForInjection`/`sanitizeForAgent`/`wrapExternalContent`; provenance `{url, finalUrl, fetchedAt, title, contentHash, bytes}`.
- Кэш `url_fetch_cache` tenant-scoped, TTL 1h (env), не хранит cookies/auth; повторный fetch уважает TTL; `Cache-Control`/robots не игнорируются без причины (проверять robots? v1: уважать `noindex`? решаем: не кэшировать `Cache-Control: no-store`/private; robots не парсим, но allowlist доменов/лимиты обязательны; документировать).
- Ссылка в сообщении не запускает fetch автоматически без выбора инструмента/намерения; инструмент `web_fetch`/`url_context` только по запросу/decision plan; для group/rooms — untrusted.

**Типы/таблицы (`migration.w6_url_v1`):**
```ts
interface UrlContextRequest { url: string; maxBytes?: number; timeoutMs?: number }
interface UrlContextResult {
  url: string; finalUrl: string; title?: string; content: string; mime: string;
  status: number; bytes: number; contentHash: string; fetchedAt: string; truncated: boolean;
}
```
```sql
CREATE TABLE IF NOT EXISTS url_fetch_cache (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, normalized_url_hash TEXT NOT NULL,
  url TEXT NOT NULL, final_url TEXT, title TEXT, status INTEGER NOT NULL,
  mime TEXT, content_md TEXT, bytes INTEGER NOT NULL, content_hash TEXT NOT NULL,
  fetched_at TEXT NOT NULL, expires_at TEXT NOT NULL,
  UNIQUE(tenant_id, normalized_url_hash)
);
CREATE INDEX IF NOT EXISTS idx_url_cache_expiry ON url_fetch_cache(expires_at);
```
**Файлы/реализация:**
- `packages/policy/src/url.ts`: `normalizeUrlForPolicy`, `isPrivateIp` (IPv4/IPv6 ranges), `validateUrl(url)`, `validateRedirect`, `assertAllowedContentType`; чистые функции + тесты.
- `packages/web-tools/src/fetch.ts` (существующий `web_fetch` service) — применить policy/redirect/timeouts/size/extraction; если web-tools реализован иначе, добавить адаптер в `apps/api/src/app/tools/web-tools.ts`; новый `apps/api/src/app/url/context-service.ts` (кэш + fetch + extraction + sanitize) с injectable fetch для тестов.
- `apps/api/src/app/turns/worker.ts` (`executeTool` case `web_fetch`/`url_context`): вызывать `UrlContextService`, результат sanitize/wrap + provenance; добавить `url_context`/`web_fetch` в tool catalog/decision plan (если нет); context-builder при явном URL + выбранном tool — включить краткий результат в dynamic tail; не включать полный HTML.
- API optional `POST /api/app/tools/url-context` (capability `chat:send`/`tools:read`, rate-limited) для PWA preview; `GET /api/app/url/cache` owner/admin debug.
- PWA: вложение ссылки в composer → чип «Прочитать страницу» (вызывает tool), отображение title/source; Telegram — tool path; docs/SECURITY.md.

**Тесты/acceptance:**
- `packages/policy/src/url.test.ts`: все private/reserved IPv4/IPv6, DNS rebinding, redirect to private, credentials, unsupported scheme/content.
- `apps/api/src/url-context.test.ts`: mock fetch success/HTML extraction/injection/too large/timeout/cache/no-store; tenant scope; prompt injection wrapped; tool result provenance; SSRF blocked.
- Rollout `GRIHA_URL_CONTEXT=1`; `GRIHA_URL_MAX_BYTES`, `GRIHA_URL_TIMEOUT_MS`, `GRIHA_URL_CACHE_TTL_MS`; rollback; metrics `url_fetch_total{ok,blocked,error}`.

---

### U22 — ACP/app-server/SDK/remote + external agents (21 SP, P=2.60)

**Цель:** Гриша умеет быть хостом внешних ACP-агентов и сам выступать как ACP/app-server backend; стабильный typed протокол для CLI/SDK/IDE и удалённых executor'ов без нового публичного shell-доступа.

**Business rules:**
- ACP/внешний агент — **backend/role**, не «безопасный инструмент»: запускается в runtime/sandbox (если доступен), с ограниченным env, рабочей директорией workspace, секретами через secretRef, без наследования всех env/ключей; каждое действие с мутацией/exec проходит execpolicy/approval (как минимум permission request ACP маппится в `app_approvals`).
- Remote executor — только owner/admin, регистрируется одноразовым pairing/публичным ключом (переиспользовать `peer-links`/devices auth), исходящее соединение/подписанные задания; никакого входящего shell; remote job ограничен workspace/лимитами; отзыв устройства немедленно блокирует.
- App-server/ACP протокол версионирован (`protocolVersion:1`), строгая Zod-валидация входящих JSON-RPC, max frame size, idle timeout, cancel/kill process group; события транслируются в `EventEnvelope`; секреты/аудио/сырые sensitive результаты не логируются.
- Внешний агент не может расширять Grisha capabilities/tools; его tools/permissions живут внутри его процесса, но Grisha approval/audit фиксирует разрешённые запуски/файловые действия; `session/cancel` обязателен.
- SDK/CLI headless — stateless запросы к app-server; авторизация как у API (cookie/device token); ACP server mode — только stdio, запускается владельцем/локально; не открывает сеть по умолчанию.

**Типы/таблицы (`migration.w6_acp_v1`):**
```ts
type AcpBackendStatus = "enabled"|"disabled"|"unhealthy";
interface AcpBackendRecord {
  id: string; tenantId: string; name: string; command: string; args: string[];
  envSecretRefs: Record<string,string>; cwd?: string; sandboxProfileId?: string;
  enabled: boolean; status: AcpBackendStatus; capabilities?: Record<string, unknown>;
  version?: string; lastHealthAt?: string; createdAt: string; updatedAt: string;
}
interface AcpSessionRecord {
  id: string; tenantId: string; userId: string; conversationId: string; backendId: string;
  externalSessionId?: string; status: "starting"|"ready"|"busy"|"closed"|"failed";
  cursorSeq: number; startedAt: string; endedAt?: string; lastError?: string;
}
interface RemoteExecutorRecord {
  id: string; tenantId: string; name: string; endpoint?: string; publicKey: string;
  status: "pending"|"active"|"revoked"; capabilities?: Record<string, unknown>; lastSeenAt?: string;
}
```
```sql
CREATE TABLE IF NOT EXISTS acp_backends (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL, command TEXT NOT NULL,
  args_json TEXT NOT NULL DEFAULT '[]', env_secret_refs_json TEXT NOT NULL DEFAULT '{}',
  cwd TEXT, sandbox_profile_id TEXT, enabled INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'disabled',
  capabilities_json TEXT, version TEXT, last_health_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_acp_backends_tenant ON acp_backends(tenant_id, name);
CREATE TABLE IF NOT EXISTS acp_sessions (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
  backend_id TEXT NOT NULL, external_session_id TEXT, status TEXT NOT NULL,
  cursor_seq INTEGER NOT NULL DEFAULT 0, started_at TEXT NOT NULL, ended_at TEXT, last_error TEXT
);
CREATE INDEX IF NOT EXISTS idx_acp_sessions_conv ON acp_sessions(tenant_id, conversation_id, started_at DESC);
CREATE TABLE IF NOT EXISTS remote_executors (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL, endpoint TEXT, public_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', capabilities_json TEXT, last_seen_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revoked_at TEXT
);
```
**Протокол (`@griha/protocol`):**
- `src/acp/jsonrpc.ts`: `JsonRpcRequest/Response/Notification`, error codes, Zod schemas; `Content-Length`? ACP uses newline-delimited JSON? Зафиксировать: newline-delimited JSON (NDJSON) поверх stdio (стандартный ACP/JSON-RPC для CLI-агентов); parser с max line 2MB; поддержка `id`/`method`/`params`.
- Методы клиента к внешнему агенту (v1 subset): `initialize` (client info/capabilities), `session/new`, `session/load` (если backend поддерживает), `session/prompt`, `session/cancel`, `session/update` (notification), `fs/read_text_file`, `fs/write_text_file` (только workspace-read/write policy), `terminal/create|output|wait_for_exit|kill`, `request_permission` (client→user; маппится в approval; no auto yolo). Если backend не поддерживает метод → JSON-RPC `-32601`; capabilities публикуются.
- App-server: `src/app-server.ts` — typed request/response/event envelopes; methods `session.create`, `session.prompt`, `session.cancel`, `session.resume`, `session.list`, `approval.resolve`, `events.subscribe`; transport local HTTP/WS (existing API) + stdio (`scripts/griha-app-server.ts`) для SDK/CLI; generated client-safe types, no secrets.
- ACP server (Гриша как агент): `scripts/griha-acp-server.ts` — stdio JSON-RPC; methods `initialize`, `session/new`, `session/prompt`, `session/cancel`; вызывает внутренний runtime/turn API (локальный HTTP/WS/DB) без публичного bind; permission requests → approval; только owner/local process.

**Файлы/реализация:**
- `packages/protocol/src/{acp,app-server,index}.ts`; `apps/api/src/app/acp/service.ts` — CRUD backends, health (`--version`/initialize с таймаутом в runtime), spawn process (`spawn` без shell, group kill, restricted env, cwd), session lifecycle/NDJSON parser/event bridge/approval bridge, secrets resolve at spawn; `apps/api/src/app/acp/server.ts` — Grisha ACP server; `apps/api/src/app/remote/executors.ts` — pairing/register/heartbeat/revoke, signed job envelope, WS/HTTP poll; jobs только из утверждённых tools и sandbox.
- API routes `apps/api/src/routes/app/acp.ts`: `GET/POST /acp/backends`, `PATCH /acp/backends/:id`, `POST /acp/backends/:id/health`, `GET/POST /acp/sessions`, `POST /acp/sessions/:id/prompt|cancel`, `GET /acp/sessions/:id`; `routes/app/remote.ts`: `GET /remote/executors`, `POST /remote/executors/pair`, `POST /remote/executors/:id/revoke`; mount in `index.ts`; `meta.features.acp/remote`.
- Worker/sync: ACP session prompt создаёт run/turn (U02) или транслирует внешний agent response в `messages`/events; cancellation через `AbortController`/process kill; approvals use existing `app_approvals` with actionHash.
- Remote: device auth/peer links reuse; signed job protocol (HMAC/Ed25519? use existing peer token; store public key; signature verify); remote executor calls runtime/sandbox; results/artifacts streamed/capped; no shell endpoint.
- PWA settings: ACP backends list/health, sessions; remote executors; owner/admin only; docs/EXTERNAL-TOOLS.md/CLI-TOOLS.md/SECURITY.md.
- No mandatory `werift`/native here; ACP process adapter uses stdio only.

**Тесты/acceptance:**
- `packages/protocol/src/acp/*.test.ts`: JSON-RPC schema/errors/framing/cancel; `apps/api/src/acp.test.ts`: mock ACP subprocess (node script) initialize/session/prompt/update/cancel; secrets not in env/log; sandbox/policy denial; approval bridge; process group kill on timeout; tenant isolation; health; resume.
- `apps/api/src/remote.test.ts`: pair/revoke/signature/replay/heartbeat; no unauthorized job; workspace scope; audit.
- CLI/server smoke: `scripts/griha-app-server.ts`/`scripts/griha-acp-server.ts` with mock client; docs/SDK snippet.
- Rollout `GRIHA_ACP_ENABLED=0` default; `GRIHA_ACP_BACKENDS` per tenant/owner; `GRIHA_REMOTE_EXEC=0`; kill switch; metrics `acp_sessions`, `acp_errors`, `remote_jobs`.

---

### U16 — Subagents/teams + strict guardrails (13 SP, P=2.59)

**Цель:** делегировать тяжёлые/параллельные подзадачи изолированным child-агентам/команде, не раздувая основной контекст и не размывая права/бюджеты.

**Business rules:**
- Subagent — отдельный run/conversation context; родитель получает только `resultSummary` (≤4000 chars) + artifact refs, не весь tool loop; исходный контекст — только явно переданный brief + разрешённые файлы.
- Лимиты по умолчанию: `maxDepth=2` (root=0, child=1, grandchild=2), `maxChildrenPerParent=5`, `maxTurns=10`, `timeoutMs=120000`, `maxBudgetUsd=...`/tokens, `maxConcurrent=5` на пользователя/комнату; рекурсивный spawn запрещён при `depth >= maxDepth` или если `GRIHA_SUBAGENT_ALLOW_RECURSION=0` (default 0 в v1; depth 1).
- **Permission intersection:** effective capabilities/tools/approval profile child = intersection(parent effective, child role/agent profile, tenant/room policies, skill/assignment allowlists). MCP tools по умолчанию запрещены в subagent (`GRIHA_SUBAGENT_MCP=0`); schedule/automation/plugin install/host self-change запрещены.
- Approval: approval родителя на конкретное действие не даёт blanket-разрешение child; child может использовать только approval с совпадающим actionHash/scope; новые действия снова проходят policy/approval/guardian; `decideApproval` consumption.
- Teams (persistent): owner/admin создаёт team в room/workspace; coordinator + участники (agent profiles) имеют task board/mailbox/mission log; team не работает при YOLO/скрытом auto; team state tenant/room-scoped; максимум участников/параллельных задач; результат coordinator возвращает в room/turn.
- Subagent/team не может менять правила комнаты, capability, billing, schedule; все события/сообщения проходят injection/sanitize; child не видит чужие tenant/room данные.

**Типы/таблицы (`migration.w6_subagents_v1`):**
```ts
type SubagentStatus = "queued"|"running"|"waiting_approval"|"completed"|"failed"|"cancelled";
interface SubagentRun {
  id: string; tenantId: string; userId: string; parentTurnId?: string; parentSubagentId?: string;
  conversationId: string; roomId?: string; agentProfileId?: string; role?: string;
  depth: number; status: SubagentStatus; maxTurns: number; turnsUsed: number;
  timeoutMs: number; maxBudgetUsd?: number; costUsd: number; tokensUsed: number;
  permissionProfileJson: string; resultSummary?: string; artifactRefsJson?: string;
  createdAt: string; finishedAt?: string;
}
interface AgentTeam { id: string; tenantId: string; roomId?: string; name: string; coordinatorProfileId?: string; status: "active"|"paused"|"archived"; maxConcurrent: number; }
interface TeamTask { id: string; teamId: string; title: string; description?: string; status: "open"|"in_progress"|"blocked"|"done"; assigneeAgentId?: string; dependsOnJson?: string; createdAt: string; updatedAt: string; }
interface AgentMailboxMessage { id: string; teamId: string; fromAgentId?: string; toAgentId?: string; kind: "message"|"result"|"question"; body: string; createdAt: string; readAt?: string; }
```
```sql
CREATE TABLE IF NOT EXISTS subagent_runs (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, parent_turn_id TEXT,
  parent_subagent_id TEXT, conversation_id TEXT NOT NULL, room_id TEXT, agent_profile_id TEXT,
  role TEXT, depth INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, max_turns INTEGER NOT NULL DEFAULT 10,
  turns_used INTEGER NOT NULL DEFAULT 0, timeout_ms INTEGER NOT NULL DEFAULT 120000,
  max_budget_usd REAL, cost_usd REAL NOT NULL DEFAULT 0, tokens_used INTEGER NOT NULL DEFAULT 0,
  permission_profile_json TEXT NOT NULL DEFAULT '{}', result_summary TEXT, artifact_refs_json TEXT,
  created_at TEXT NOT NULL, finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_subagent_parent ON subagent_runs(parent_turn_id, created_at DESC);
CREATE TABLE IF NOT EXISTS agent_teams (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, room_id TEXT, name TEXT NOT NULL,
  coordinator_profile_id TEXT, status TEXT NOT NULL DEFAULT 'active', max_concurrent INTEGER NOT NULL DEFAULT 3,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS team_tasks (
  id TEXT PRIMARY KEY, team_id TEXT NOT NULL, title TEXT NOT NULL, description TEXT,
  status TEXT NOT NULL DEFAULT 'open', assignee_agent_id TEXT, depends_on_json TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_mailbox (
  id TEXT PRIMARY KEY, team_id TEXT NOT NULL, from_agent_id TEXT, to_agent_id TEXT,
  kind TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL, read_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_agent_mailbox_team ON agent_mailbox(team_id, created_at DESC);
```
**Файлы/реализация:**
- `packages/secretary-core/src/subagents.ts`: типы, `intersectPermissionProfiles`, `computeChildPermissions`, limits validation; `apps/api/src/app/subagents/service.ts`: spawn/enqueue (U02), claim/run (worker), cancel, result summary, budget/timeout, permission enforcement; `apps/api/src/app/subagents/team-service.ts`: team/task/mailbox CRUD, coordinator loop; `store.ts`: CRUD/methods; `worker.ts` `executeJob` kind `subagent_run` / team task; `processToolBatch` checks tool/agent tags: `spawn_agent`/`delegate_task`? Name tools in tool catalog: `spawn_agent`, `send_subagent_message`, `check_subagent_status`, `get_subagent_result`, `team_*`; add catalog/decision-plan; PWA/Telegram: team panel/room thread; API `routes/app/subagents.ts` + `teams.ts`.
- Tools:
  - `spawn_agent({role|agentProfileId, brief, maxTurns?, timeoutMs?, budgetUsd?})` — validates caps, creates subagent_run + conversation context? Use a new child conversation kind `personal`/`hidden`? Plan: child conversation row with `kind='subagent'`? Existing ConversationKind type may only personal/group; avoid schema enum? Use `conversations` existing with `kind='personal'` and `hidden` flag? Add ensureColumn `conversations.hidden_subagent INTEGER DEFAULT 0` or use `subagent_runs` + `turn` in room? Better: subagent_run has conversationId = parent conversation (events not visible to user?) and separate context built from brief; no need new conversation row; worker executes a synthetic turn/loop with `SubagentRun` context; result summary returned; if agent uses tools requiring conversation, pass parent conversation but scope limited; events filtered from parent feed. Plan: synthetic `RunContext` with `subagentRunId`; no user-visible messages except summary; tool `send_subagent_message`? Minimal: parent waits/polls tool? Use async: spawn returns subagentRunId; parent continues; `get_subagent_result` returns status/result; `check_status` list. For blocking delegation, tool `delegate_task` can await up to timeout (but no long blocking? Use queue + polling by model turns; tools return queued). Plan specify async tools with status/result; team coordinator can use mailbox/task board.
  - Permissions intersection computed at spawn and stored; each child tool call evaluates effective subset; no schedule/plugin install/host self-change/capability changes; MCP disabled default.
- API: `GET/POST /subagents`, `GET /subagents/:id`, `POST /subagents/:id/cancel`; `GET/POST /teams`, `/teams/:id/tasks|messages`; capability checks; tenant/room scope; audit events `subagent.spawned/completed/failed`, `team.*`.
- Retention: subagent_runs/mailboxes retention; summary only after completion; no secrets in result; artifacts refs path-scoped.

**Тесты/acceptance:**
- `apps/api/src/subagents.test.ts`: depth/children/concurrency limits; permission intersection (child cannot call parent-only tool/MCP/host_write; approval not inherited); budget/timeouts/cancel; summary only returned; tenant/room isolation; tool catalog/decision plan; no infinite spawn; audit.
- `apps/api/src/teams.test.ts`: task board dependency/mailbox/coordinator; concurrent limit; tenant scope; paused/archived; events.
- `packages/secretary-core/src/subagents.test.ts`: intersection/limits.
- Rollout `GRIHA_SUBAGENTS=0` default; owner enable; `GRIHA_SUBAGENT_MCP=0`; team flag; kill switch; metrics `subagent_runs`, `subagent_cost`, `team_tasks_open`.

---

## W7 — Connectors and episodic memory (34 SP)

### U20 — Connectors + thread bindings + sender policy (13 SP, P=2.38)

**Цель:** подключить внешние каналы (кроме существующего Telegram/PWA) через единый adapter-слой с thread<->session bindings, allowlist отправителей и доставкой результатов автоматизаций, без auto-approve по умолчанию.

**Business rules:**
- Каждый connector имеет `kind` (`telegram`, `slack`, `discord`, `google_chat`, `whatsapp`, `linear`), tenant/user/space scope, secretRefs (токены в `app_secrets`/vault), enabled; конфиг валидируется Zod; health/verification.
- Webhook входящий: публичный route только с проверкой подписи/секрета конкретного провайдера (Slack signature/timestamp, Discord ed25519? по возможности; если провайдер не даёт — shared secret HMAC), лимит тела, дедуп event id; недоверенный payload не парсится до проверки; ошибка → 401 без деталей.
- `connector_threads`: внешний thread/channel ↔ conversation/room; новая входящая нить создаёт/продолжает личную/комнатную беседу только если sender разрешён; по умолчанию `sender policy = deny` для новых connectors, owner добавляет allow-правила или pairing code (как в existing Telegram/peer).
- Sender rules: allow/deny по external user id/домену; hook-command/approval для опасных действий; inbound message всегда untrusted (wrapExternalContent/scan injection); auto-approve в connector запрещён по умолчанию (в отличие от Cline), даже если нет allowlist — только owner can enable explicit `autoApprove` with warning.
- Доставка: outbound ответ/automation result → thread/conversation; failure retry с backoff/ограничением; секреты не логируются; rate limit per connector/tenant.
- существующий Telegram (`room_telegram_bindings`/bridge) остаётся работать; новый слой не ломает его; постепенно может использовать adapter protocol, но не переписывать Telegram в W7 без тестов.

**Типы/таблицы (`migration.w7_connectors_v1`):**
```ts
type ConnectorKind = "telegram"|"slack"|"discord"|"google_chat"|"whatsapp"|"linear";
interface ConnectorAdapter {
  kind: ConnectorKind;
  verifyWebhook(input: { headers: Record<string,string>; rawBody: string; secret: string; nowMs: number }): { ok: boolean; eventId?: string; timestamp?: number };
  parseInbound(input: { headers: Record<string,string>; rawBody: string }): { externalThreadId: string; externalUserId: string; senderName?: string; text?: string; attachments?: unknown[]; eventId: string; replyTo?: string };
  send(input: { config: ConnectorConfig; threadId: string; text: string; attachments?: unknown[] }): Promise<{ externalMessageId?: string }>;
}
interface ConnectorThread { id: string; tenantId: string; connectorId: string; externalThreadId: string; conversationId: string; externalChannelId?: string; createdAt: string; updatedAt: string }
interface ConnectorSenderRule { id: string; tenantId: string; connectorId: string; externalUserId?: string; domain?: string; action: "allow"|"deny"; note?: string; createdBy: string; createdAt: string }
```
```sql
CREATE TABLE IF NOT EXISTS connector_threads (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, connector_id TEXT NOT NULL,
  external_thread_id TEXT NOT NULL, conversation_id TEXT NOT NULL, external_channel_id TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(tenant_id, connector_id, external_thread_id)
);
CREATE INDEX IF NOT EXISTS idx_connector_threads_conv ON connector_threads(tenant_id, conversation_id);
CREATE TABLE IF NOT EXISTS connector_webhook_events (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, connector_id TEXT NOT NULL,
  event_id TEXT NOT NULL, received_at TEXT NOT NULL, status TEXT NOT NULL,
  payload_hash TEXT NOT NULL, UNIQUE(connector_id, event_id)
);
CREATE TABLE IF NOT EXISTS connector_sender_rules (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, connector_id TEXT NOT NULL,
  external_user_id TEXT, domain TEXT, action TEXT NOT NULL, note TEXT,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_connector_sender_rules ON connector_sender_rules(connector_id, external_user_id, domain);
```
**Файлы/реализация:**
- `packages/connectors/src/types.ts`, `registry.ts`, `adapters/{slack,discord,google-chat,whatsapp,linear,telegram}.ts`; HTTP fetch/headers/signature crypto через `node:crypto`; `verifySlackSignature` (v0 HMAC timestamp+body), generic HMAC, provider-specific where documented; if signature scheme unavailable → reject connector config or require shared-secret proxy (documented).
- `apps/api/src/app/connectors/service.ts` расширить/новый `channel-service.ts`: config CRUD, thread resolve/create, sender rule check, inbound handler, outbound send/delivery retry, health; `connector_webhook_events` dedupe.
- API:
  - `GET/POST /api/app/connectors`, `PATCH/DELETE /connectors/:id`, `POST /connectors/:id/test`
  - `GET/POST/DELETE /connectors/:id/sender-rules`
  - `POST /api/app/connectors/:connectorId/webhook` — public path allowlist in `index.ts` `isPublicAppPath` (signature validated; no session); per-IP/tenant rate limit; max body 1MB; never log raw body.
  - `GET /connectors/:id/threads` (owner/admin).
- Inbound flow: verify raw body before JSON → parse → dedupe event → sender rule/ pairing → resolve/create conversation/room (scope mapping) → create message/turn via `RunQueue`/U02 (idempotency `connector:<connectorId>:<eventId>`) → events/SSE.
- Outbound/automation delivery: `NotificationDispatcher`/automation result route uses `connector_threads` → adapter.send; retry max 3/backoff; redact tokens.
- Existing Telegram routes/bridge: adapter wrapper optional; no break; keep old tests green.
- PWA `screens/connectors.ts` — config/sender rules/threads/health; Telegram already exists; new channels shown if implemented; docs/CONNECTORS? extend `EXTERNAL-API-SECRETS.md`/`CONNECTORS`.

**Тесты/acceptance:**
- `packages/connectors/src/*.test.ts`: signature verify vectors per adapter, timestamp tolerance, event parse; `apps/api/src/connectors-channel.test.ts`: invalid signature 401; replay dedupe; sender deny default; allow list; thread binding create/continue; tenant isolation; payload untrusted; no auto-approve; outbound retry; secret redaction.
- Adapter smoke with mock fetch for Slack/Discord/etc.; no real external creds in CI.
- Rollout: each connector `enabled=false` default; per-tenant opt-in; `GRIHA_CONNECTORS_V2=1`; kill switch; metrics `connector_inbound_total`, `connector_rejected`, `connector_delivery_failed`.

---

### U18 — Episodic memory extraction + consolidation pipeline (21 SP, P=2.34)

**Цель:** Гриша учится на завершённых диалогах/задачах: извлекает структурированные эпизодические воспоминания с истоками/цитатами, консолидирует/дедуплицирует их, использует в будущих ответах, но не смешивает tenant/room и не тратит бесконтрольно LLM-бюджет.

**Business rules:**
- **Opt-in:** `GRIHA_MEMORY_CONSOLIDATION` default off для tenant; owner включает; room/personal scope раздельно; group/room memories не перетекают в личные и наоборот; `memory_items` (существующие факты) сохраняются, episodic — дополнительный слой.
- Извлекаются только завершённые turn'ы/автоматизации; не из текущего незавершённого ответа; удалённые/секретные сообщения исключаются; секреты вырезаются паттернами/`captureSecrets`/redaction **до** отправки в модель и записи.
- Фаза 1 (extract per rollout/turn): structured JSON `{title, summary, facts[], importance, confidence, citations[{messageId,turnId,quoteHash}], scope}`; idempotency по `(tenant,user,sourceTurnId)`; retries/lease через `background_jobs`; стоимость в ledger с jobId.
- Фаза 2 (consolidate, global per tenant/user): single-flight lock (active consolidation run unique); dedupe/merge по content hash/похожести FTS + rules (без embeddings); rank по формуле §1.6.4; archive старые/малоиспользуемые; генерировать `candidate skills` только как предложения (не включать автоматически); локальный write, no network, no approvals, отдельный subagent/runner; budget/timeout caps; FTS update.
- Read path: `SqliteSecretaryMemoryPort.recallSync`/context-builder combine memory_items + episodic (status consolidated, scope match, FTS query + rank); top K (existing budget), wrap as untrusted memory, citations optional in UI; increment `usageCount`/`lastUsedAt` when injected; user can delete/forget by id or scope; no hidden resurrection.
- Retention: episodic memory TTL/decay; user delete; group room delete; consolidation run cleanup; backup/export.

**Типы/таблицы (`migration.w7_memory_v1`):**
```ts
type EpisodicStatus = "candidate"|"consolidated"|"archived"|"rejected";
interface EpisodicMemoryRecord {
  id: string; tenantId: string; userId: string; conversationId?: string; roomId?: string;
  sourceTurnId?: string; sourceMessageId?: string; kind: "fact"|"preference"|"event"|"procedure"|"summary";
  title: string; summary: string; facts: string[]; citations: Array<{ messageId?: string; turnId?: string; quoteHash?: string }>;
  status: EpisodicStatus; importance: number; confidence: number; usageCount: number;
  lastUsedAt?: string; contentHash: string; createdAt: string; updatedAt: string;
}
interface MemoryConsolidationRun { id: string; tenantId: string; userId?: string; status: "running"|"done"|"failed"; model?: string; tokens: number; costUsd: number; stats: Record<string, number>; startedAt: string; finishedAt?: string; error?: string }
```
```sql
CREATE TABLE IF NOT EXISTS episodic_memories (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL,
  conversation_id TEXT, room_id TEXT, source_turn_id TEXT, source_message_id TEXT,
  kind TEXT NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL,
  facts_json TEXT NOT NULL DEFAULT '[]', citations_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'candidate', importance REAL NOT NULL DEFAULT 5,
  confidence REAL NOT NULL DEFAULT 0.7, usage_count INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT, content_hash TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(tenant_id, user_id, source_turn_id)
);
CREATE INDEX IF NOT EXISTS idx_episodic_scope ON episodic_memories(tenant_id, user_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_episodic_room ON episodic_memories(tenant_id, room_id, status);
CREATE VIRTUAL TABLE IF NOT EXISTS episodic_memory_fts USING fts5(episodic_memory_id UNINDEXED, title, summary, facts_text);
CREATE TABLE IF NOT EXISTS memory_consolidation_runs (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL DEFAULT '', status TEXT NOT NULL,
  model TEXT, tokens INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0,
  stats_json TEXT NOT NULL DEFAULT '{}', error TEXT, started_at TEXT NOT NULL, finished_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_memory_consolidation_running
  ON memory_consolidation_runs(tenant_id, user_id) WHERE status = 'running';
CREATE TABLE IF NOT EXISTS memory_citations (
  id TEXT PRIMARY KEY, memory_id TEXT NOT NULL, tenant_id TEXT NOT NULL,
  message_id TEXT, turn_id TEXT, quote_hash TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memory_citations_memory ON memory_citations(memory_id);
```
**Файлы/реализация:**
- `packages/secretary-core/src/memory-rules.ts` — расширить/types/redaction (уже есть memory rules); `packages/secretary-data/src/memory-port.ts` — read path combine; `store.ts` — CRUD/FTS/watermark/dedupe/status/usage increment/retention; `packages/secretary-data/src/episodic-memory.ts` новый репозиторий.
- `apps/api/src/app/memory/pipeline.ts`: `enqueueExtraction(turn)` (после `finishTurn`/`executeTurn`, если flag/scope), `runExtractionJob` (background_jobs kind `memory_extract`), `runConsolidation` (lock/unique active, single-flight per tenant/user, budget from env `GRIHA_MEMORY_CONSOLIDATION_DAILY_USD=0.20`, max tokens; model role `weak`; JSON schema; parse/validate; fallback no write; redact); `consolidate` chooses candidates, merges/dedupes with FTS + normalized hash, updates statuses/citations/FTS, archives low-rank, records run/cost; candidates skills only to `skill_import_plans`-подобный proposal (no auto-enable).
- Worker `tick`/`executeJob` dispatch `memory_extract`/`memory_consolidate`; `context-builder.ts` memory block (around ~378) combine with episodic recall; `memory` routes `apps/api/src/routes/app/memory.ts`: `GET /memory/episodic`, `DELETE /memory/episodic/:id`, `POST /memory/consolidate` (capability `memory.consolidate`/owner), `GET /memory/consolidation-runs`; PWA `screens/memory.ts` show sections/citations/forget; Telegram `/memory` list/forget; docs/LEARNING.md.
- Extraction prompt (no tools, JSON only, max chars/result; citations must be existing message/turn ids; reject hallucinated ids); consolidation prompt (no network, local write, candidate JSON; budget).
- Cost/ledger: provider_usage jobId; if budget exhausted stop/partial success; `memory_consolidation_runs` stats.

**Тесты/acceptance:**
- `apps/api/src/episodic-memory.test.ts`: extraction schema/redaction (secret not in DB/model input); idempotency; tenant/room isolation; retries; consolidation dedupe/rank/usage/citations; no network/approval in consolidation; budget cap; delete removes FTS/citations; read path only consolidated+scope; fallback on malformed JSON; FTS query.
- `packages/secretary-data/src/memory-port.test.ts`/`store.test.ts` updates; `packages/secretary-core/src/memory-rules.test.ts`.
- E2E/quality eval: memory recall improves scenario without leaking; `eval:quality` memory category.
- Rollout `GRIHA_MEMORY_CONSOLIDATION=0` default; per-tenant opt-in; `GRIHA_MEMORY_DAILY_USD=0.20`; kill switch; metrics `memory_candidates`, `memory_consolidated`, `memory_cost_usd`, `memory_recall_hits`.

---

## W8 — Worktree Kanban, watch, QA computer-use (21 SP)

### U25 — Worktree-per-task Kanban/parallel tasks (8 SP, P=2.62)

**Цель:** рабочие задачи Kanban выполняются параллельно в изолированных git worktree, с зависимостями/ревью diff/PR, не смешивая изменения разных задач.

**Business rules:**
- Одна задача = отдельный worktree + branch `griha/task/<id>` (или указанный base), создаётся только при старте выполнения; base — явный commit/HEAD; worktree внутри разрешённого workspace root; никаких изменений в основном worktree без явного merge/PR.
- Зависимости задач: `dependsOn` — задача не стартует, пока зависимости не `done`; цикл зависимостей запрещён; параллелизм ограничен (env `GRIHA_KANBAN_MAX_PARALLEL=3`).
- Агент задачи не видит незакоммиченные изменения других worktree; runtime/sandbox привязан к worktree; лимиты budgets/turns; результат — commit/PR/diff в карточке.
- Auto-commit/PR — только по настройке (`autoCommit`, `autoPr`), не по умолчанию; push только при явном разрешении remote/credentials; audit; cleanup worktree после done/cancel с сохранением branch/commit.
- Kanban — research/owner feature; PWA UI; tenant/room scope; viewer read-only.

**Типы/таблицы (`migration.w8_kanban_v1`):**
```ts
interface WorkspaceTask {
  id: string; tenantId: string; userId: string; workspaceId: string; title: string; description?: string;
  status: "backlog"|"queued"|"running"|"review"|"done"|"failed"|"cancelled";
  dependsOnJson: string; worktreePath?: string; branch?: string; baseSha?: string;
  agentProfileId?: string; commitSha?: string; prUrl?: string; budgetUsd?: number;
  createdAt: string; updatedAt: string; startedAt?: string; finishedAt?: string;
}
```
```sql
CREATE TABLE IF NOT EXISTS workspace_tasks (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, workspace_id TEXT NOT NULL,
  title TEXT NOT NULL, description TEXT, status TEXT NOT NULL DEFAULT 'backlog',
  depends_on_json TEXT NOT NULL DEFAULT '[]', worktree_path TEXT, branch TEXT, base_sha TEXT,
  agent_profile_id TEXT, commit_sha TEXT, pr_url TEXT, budget_usd REAL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, started_at TEXT, finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_workspace_tasks_scope ON workspace_tasks(tenant_id, workspace_id, status, updated_at DESC);
```
**Файлы/реализация:**
- `packages/workspace/src/worktree/manager.ts`: safe git commands (`execFile`), create/remove/list, path validation, branch name sanitize, `git worktree prune`, cleanup; no shell; no access to `.git` beyond worktree; `status/diff` helpers.
- `apps/api/src/app/kanban/service.ts`: CRUD, dependency cycle check/topological, enqueue via U02 `background_jobs`/run queue, worker executes task with agent runtime/workspace pinned to worktree, diff/commit capture, status transition, resource limits; optional PR via existing code host? If no PR provider, store commit only and `prUrl` manual; W8 scope: commit/branch/diff; PR helper via `gh` only if configured/explicit, else deferred to existing host integration. Need avoid overclaim; plan: autoPr only if provider configured (GRIHA_GIT_PROVIDER_TOKEN) and explicit; otherwise branch/commit.
- API `routes/app/kanban.ts`: `GET/POST /kanban/tasks`, `GET/PATCH /kanban/tasks/:id`, `POST /tasks/:id/start|cancel|retry`, `GET /tasks/:id/diff`; capability `kanban.manage`; PWA `screens/kanban.ts` + nav (owner/admin), inline diff comments; audit.
- Worker `executeJob` kind `kanban_task`; cleanup retention.

**Тесты/acceptance:**
- Temp git repos, parallel isolation, dependency/cycle, cleanup, path escape, no cross-tenant; e2e UI; worktree не меняет основной workspace; approval/runtime для команд.

**Rollout/rollback:** `GRIHA_KANBAN_ENABLED=0` default (owner opt-in); max parallel; kill switch; `GRIHA_KANBAN_MAX_PARALLEL`.

---

### U29 — Watch-triggered dev sessions (8 SP, P=2.47)

**Цель:** opt-in dev-режим: сохранение файла/маркер в разрешённом workspace может запустить агентскую сессию/проверку, но без случайных запусков и без auto-approve опасных действий.

**Business rules:**
- Только owner/admin включает watch-правило (`workspaceId`, `pathGlobs`, `markers` по умолчанию `AI!` code / `AI?` ask / `AI`? зафиксировать: `AI!` — выполнить, `AI?` — ответить/предложить, plain `AI` не триггерить, чтобы избежать ложных срабатываний; примеры в docs). Watcher только внутри разрешённых workspace.
- Debounce per file (default 1500ms), max triggers per minute/rule (rate limit), ignore `.git`, node_modules, secrets; no trigger on file writes самого агента (`source:"agent"` guard) — feedback loop prevention.
- Запуск сессии идёт через U02 queue с лимитом/бюджетом; prompt строится из пути + diff/marker + инструкции; опасные действия — обычный policy/approval (никакого auto-approve); при отсутствии approval — turn ждёт/отклоняется.
- Watch выключен по умолчанию; при рестарте сканирует только изменения, не всю историю; события/audit; kill switch.
- Не запускает команды напрямую из комментария без tool-policy; не читает файлы вне workspace.

**Типы/таблицы (`migration.w8_watch_v1`):**
```ts
interface WatchRule { id: string; tenantId: string; userId: string; workspaceId: string; pathGlobs: string[]; markers: string[]; debounceMs: number; maxPerMinute: number; enabled: boolean; createdAt: string; updatedAt: string }
```
```sql
CREATE TABLE IF NOT EXISTS watch_rules (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, workspace_id TEXT NOT NULL,
  path_globs_json TEXT NOT NULL, markers_json TEXT NOT NULL, debounce_ms INTEGER NOT NULL DEFAULT 1500,
  max_per_minute INTEGER NOT NULL DEFAULT 2, enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_watch_rules_workspace ON watch_rules(tenant_id, workspace_id, enabled);
```
**Файлы/реализация:**
- `packages/workspace/src/watch/watcher.ts`: `fs.watch` (recursive there where supported) + polling mtime fallback (interval 2s) + ignore globs; safe stat/hash; emit change events; no external chokidar dependency; debounce/rate limit; `agentWriteGuard` (set of paths recently modified by our tools/worker). **Данные/миграции:** `watch_rules` (`migration.w8_watch_v1`), индексы tenant/workspace; события/аудит в существующих таблицах.
- `apps/api/src/app/watch/service.ts`: CRUD rules, start watchers for active workspaces (owner), on event read file bounded, detect markers in added lines (diff), build prompt, check `agentWriteGuard`, enqueue turn via RunQueue with idempotency; API `routes/app/watch.ts`; worker/own timer with unref; audit.
- PWA settings/watch rules owner/admin; docs/CLI-TOOLS/WORKSPACES.

**Тесты/acceptance:**
- Temp dir, marker detection (`AI!`/`AI?`, plain `AI` ignored), debounce/rate, ignored paths, no self-trigger loop, approval required for write/exec, tenant isolation, restart no replay.

**Rollout/rollback:** `GRIHA_WATCH_ENABLED=0` default; owner opt-in; kill switch; metrics `watch_triggers_total`, `watch_suppressed`.

---

### U26 — QA/computer-use skill (5 SP, P=1.67)

**Цель:** запускать ограниченные QA-проверки UI/браузера/нативных приложений через внешний harness как gated skill, получать артефакты (screenshots/logs), не давая произвольный доступ к хосту/секретам.

**Business rules:**
- Только owner/admin; `qa_run` требует approval (или policy allow для заданного allowlist URL/приложения) и выполняется в runtime/sandbox; target allowlist (URLs/domains/локальные приложения) настраивается; SSRF policy как U28.
- Внешний harness (`agent-browser`/`trycua`/project Playwright script) запускается как command в sandbox, не внутри основного процесса; не получает секреты, кроме явно разрешённых; max duration 120s, max artifacts 20/50MB, timeout/cancel kills group.
- Артефакты сохраняются в `qa_runs`/files (tenant-scoped) с redaction; результат — summary + ссылки; не автоматически превращается в инструкции/код без review.
- Никаких произвольных кликов по системным приложениям/вводу паролей/платежам; allowlist/approval; аудит каждого запуска.
- QA-скилл — не обязательная зависимость; если harness не установлен → `qa_unavailable` с инструкцией; не добавляем Chromium/native зависимости в core.

**Типы/таблицы (`migration.w8_qa_v1`):**
```ts
interface QaRun {
  id: string; tenantId: string; userId: string; skill: string; target: string;
  harness: string; status: "queued"|"running"|"done"|"failed"|"cancelled";
  approvalId?: string; artifactsJson?: string; summary?: string; costUsd: number;
  createdAt: string; finishedAt?: string;
}
```
```sql
CREATE TABLE IF NOT EXISTS qa_runs (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, skill TEXT NOT NULL,
  target TEXT NOT NULL, harness TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued',
  approval_id TEXT, artifacts_json TEXT, summary TEXT, cost_usd REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, finished_at TEXT
);
```
**Файлы/реализация:**
- `apps/api/src/app/qa/service.ts`: `QaRunner` interface, `CommandQaRunner` (configured binary/args через runtime/sandbox), validation target/allowlist, enqueue background_job `qa_run`, artifact store path `qa/<tenant>/<runId>/` with manifest/sha; API `routes/app/qa.ts`: `POST /qa/runs`, `GET /qa/runs/:id`, `POST /qa/runs/:id/cancel`; capability `qa.run`; PWA/Telegram maybe skill invocation only; `skill`/docs `QA` instructions.
- `packages/policy/src/url.ts` for target validation; `@griha/runtime` sandbox; secrets none.

**Тесты/acceptance:**
- Mock runner artifacts; approval required; allowlist/SSRF; timeout/cancel; artifact limits; tenant; no harness → clear error; audit; target outside allowlist rejected.

**Rollout/rollback:** `GRIHA_QA_RUNNER=0` default, `GRIHA_QA_ALLOWED_TARGETS`, `GRIHA_QA_HARNESS`; owner opt-in; kill switch; metrics `qa_runs_total`, `qa_artifact_bytes`.

---

# Часть III. Сводные матрицы исполнения

## 3.1. Порядок миграций и новые таблицы

| Порядок | Migration marker | Таблицы/колонки | Волна | Откат |
|---:|---|---|---|---|
| 1 | `migration.w1_runtime_v1` | `runtime_profiles`, `runtime_instances`, `sandbox_violations` | W1 | additive; flag off |
| 2 | `migration.w1_policy_v1` | `exec_policy_sets`, `exec_policy_evaluations` | W1 | additive |
| 3 | `migration.w1_cache_v1` | `provider_usage` + `cache_read_tokens`, `cache_write_tokens`, `cache_policy_version`, `cache_estimated`; `provider_cache_policies` | W1 | additive |
| 4 | `migration.w2_checkpoints_v1` | `workspace_checkpoints`, `workspace_restores`; `messages.restored_from_checkpoint_id` | W2 | additive |
| 5 | `migration.w2_events_v1` | `conversation_events.durable`, `turn_events.durable`, `sync_client_cursors` | W2 | additive |
| 6 | `migration.w2_skills_v1` | `skill_registry` columns `triggers_json`, `resources_json`, `metadata_hash`, `body_sha256`, `last_indexed_at`, `inject_mode` | W2 | additive |
| 7 | `migration.w2_plans_v1` | `plan_artifacts`, `agent_profiles`; `turns.operation_mode`, `turns.plan_id`, `room_agent_profiles.agent_profile_id` | W2 | additive |
| 8 | `migration.w2_evals_v1` | `eval_runs`, `eval_results` | W2 | additive |
| 9 | `migration.w3_compaction_v1` | `context_compactions`; `dialogue_state.summary_json`, `summary_version` | W3 | additive |
| 10 | `migration.w3_edit_v1` | `workspace_verify_configs` | W3 | additive |
| 11 | `migration.w3_queue_v1` | `turns.accepted_at/priority/max_attempts`, `background_jobs.priority/max_attempts/accepted_at` + индексы | W3 | additive |
| 12 | `migration.w3_tooldeferral_v1` | `conversation_tool_packs.deferred_groups_json`, `visibility_json` | W3 | additive |
| 13 | `migration.w3_workspace_v1` | `workspace_repo_maps`, `workspace_context_pins`; `conversations.workspace_id` | W3 | additive |
| 14 | `migration.w4_models_v1` | `model_harness_profiles`, `model_role_settings` | W4 | additive |
| 15 | `migration.w4_hooks_v1` | `hook_definitions`, `hook_invocations` | W4 | additive |
| 16 | `migration.w4_automations_v1` | `automations`, `automation_runs`, `automation_steps`, `automation_webhook_keys`, `automation_kv` | W4 | additive |
| 17 | `migration.w4_goals_v1` | `goals`, `goal_steps` | W4 | additive |
| 18 | `migration.w5_plugins_v1` | `plugins`, `plugin_settings` | W5 | additive |
| 19 | `migration.w5_permissions_v1` | `permission_profiles`, `tool_permission_rules`, `guardian_reviews` | W5 | additive |
| 20 | `migration.w6_url_v1` | `url_fetch_cache` | W6 | additive |
| 21 | `migration.w6_acp_v1` | `acp_backends`, `acp_sessions`, `remote_executors` | W6 | additive |
| 22 | `migration.w6_subagents_v1` | `subagent_runs`, `agent_teams`, `team_tasks`, `agent_mailbox` | W6 | additive |
| 23 | `migration.w7_connectors_v1` | `connector_threads`, `connector_webhook_events`, `connector_sender_rules` | W7 | additive |
| 24 | `migration.w7_memory_v1` | `episodic_memories`, `episodic_memory_fts`, `memory_consolidation_runs`, `memory_citations` | W7 | additive |
| 25 | `migration.w8_kanban_v1` | `workspace_tasks` | W8 | additive |
| 26 | `migration.w8_watch_v1` | `watch_rules` | W8 | additive |
| 27 | `migration.w8_qa_v1` | `qa_runs` | W8 | additive |

**Правило:** каждый marker создаётся в `packages/secretary-data/src/store.ts` через `this.db.transaction`; если миграция упала — marker не пишется; повторный запуск идемпотентен. Все новые таблицы имеют индексы по tenant/scope, перечисленные в разделах волн.

## 3.2. Карта новых/изменяемых файлов (сводно)

| Область | Новые файлы/пакеты | Изменяемые файлы/функции |
|---|---|---|
| Policy | `packages/policy/src/{index,execpolicy/types,execpolicy/tokenize,execpolicy/prefix,analyzers,evaluate,url}.ts` | `apps/api/src/app/turns/worker.ts` (`processToolBatch`, `executeTool`), `packages/cli-tools/src/service.ts` (`invoke`) |
| Runtime | `packages/runtime/src/{policy,manager,backends/*}.ts` | `packages/cli-tools/src/executor.ts` (`runCliAction`), `apps/api/src/app/turns/worker.ts` (`executeCliTool`), `apps/api/src/app/config.ts` (`SecretaryAppConfig`) |
| Workspace | `packages/workspace/src/{checkpoint/*,edit/*,repomap/*,context-pins.ts,worktree/manager.ts,watch/watcher.ts}` | `apps/api/src/app/turns/worker.ts` (checkpoint/verify), `apps/api/src/routes/app/host.ts`, `context-builder.ts` |
| Protocol | `packages/protocol/src/{events,sync,acp,app-server,index}.ts` | `packages/client-runtime/src/{sync-client,types}.ts`, `apps/api/src/routes/app/sync.ts`, `apps/secretary/src/app.ts` (`subscribeConversation` ~757, `subscribeTurn` ~1125) |
| Context/AI | `apps/api/src/app/turns/{compaction,edit-reflection}.ts`, `packages/secretary-core/src/{context-policy,hooks,goals,permissions,subagents}.ts` | `context-builder.ts` (`buildDialogueContext:243`, `maybeSummarizeDialogue:596`, `historyMessages:184`), `provider-call.ts` (`runProviderCall:131`), `token-efficiency.ts`, `tool-packs.ts` |
| Skills/Plugins | `apps/api/src/app/plugins/{loader,runtime,installer,migrate-skills}.ts`, `apps/api/src/app/hooks/service.ts` | `packages/skills/src/{types,parse,discover,format,policy}.ts`, `packages/tool-catalog` (`enable_tools`, `skill_read`, `plan_submit`), `apps/api/src/routes/app/skills.ts` |
| Automations/Goals | `apps/api/src/app/{automations/service.ts,goals/service.ts}`, `packages/workflows/src/{cron,automation}.ts` | `worker.ts` (`tick:269`, `executeJob:802`), `packages/secretary-data/src/store.ts`, `apps/api/src/routes/app/workflows.ts` |
| Permissions | `apps/api/src/app/security/guardian.ts`, `apps/api/src/routes/app/permissions.ts` | `routes/app/approvals.ts`, `worker.ts` (`processToolBatch:2106`, `executeTool:939`), `packages/secretary-core/src/index.ts` |
| ACP/connectors/memory/UI | `apps/api/src/app/{acp,remote,qa,connectors,memory,evals,watch,kanban}/*`, `packages/connectors/src/*`, `apps/secretary/src/screens/{automations,kanban,qa,goals}.ts` | `apps/api/src/app/index.ts` (mount routes/features), `apps/secretary/src/app.ts`, `screens/thread.ts`, `screens/rooms.ts`, `screens/settings.ts`, `types.ts`, `state.ts`, `public/sw.js` |

**Правило ownership:** новый функционал не добавляется в `store.ts` монолитным блоком без методов/resитории; для сложных сущностей (plugins, automations, memory, acp) — отдельные `*-repository.ts`/service в `apps/api/src/app/<domain>/` и тонкие методы store.

## 3.3. Feature flags и переменные окружения (полный контур)

| Env | Default | Где | Rollback/смысл |
|---|---|---|---|
| `GRIHA_SANDBOX_MODE` | `shadow` | W1 | `off|shadow|enforce`; новые tools только в sandbox |
| `GRIHA_SANDBOX_BACKEND` | `auto` | W1 | `bwrap|seatbelt|container|host|auto` |
| `GRIHA_SANDBOX_ALLOW_HOST` | `0` | W1 | только owner, audit |
| `GRIHA_SANDBOX_ALLOW_HOST=0` + `GRIHA_SANDBOX_MODE=off` | — | W1 | legacy tools; запрещено для новых |
| `GRIHA_RUNTIME_IDLE_MS` | `600000` | W1 | idle release |
| `GRIHA_EXECPOLICY_MODE` | `shadow` | W1 | `off|shadow|enforce` |
| `GRIHA_PROMPT_CACHE_MODE` | `shadow` | W1 | cache policy; `off` fallback |
| `GRIHA_CACHE_KEEPALIVE_MS` | `0` | W1 | keepalive only >0 |
| `GRIHA_CHECKPOINTS` | `1` | W2 | вкл/выкл |
| `GRIHA_CHECKPOINT_RETENTION_DAYS` | `14` | W2 | retention |
| `GRIHA_SYNC_V2` | `1` | W2 | fallback old SSE |
| `GRIHA_PROGRESSIVE_SKILLS` | `0` (до eval) → `1` | W2 | rollback legacy skill body |
| `GRIHA_SKILL_CATALOG_MAX_CHARS` | `6000` | W2 | бюджет |
| `GRIHA_SKILL_INJECT_MAX_CHARS` | `6000` | W2 | бюджет |
| `GRIHA_PLAN_MODE` | `1` | W2 | отключает Plan/Act |
| `GRIHA_EVAL_LIVE` | `0` | W2 | explicit live bench |
| `GRIHA_EVAL_MAX_CALLS`/`GRIHA_EVAL_MAX_BUDGET_USD` | `50`/`5` | W2 | cost guard |
| `GRIHA_COMPACTION_STRUCTURED` | `0` → `1` | W3 | fallback extractive |
| `GRIHA_COMPACTION_MAX_TOKENS` | `1200` | W3 | summary limit |
| `GRIHA_CONTEXT_COMPACTION_V2` | existing | W3 | existing flag |
| `GRIHA_TOOL_DEFERRAL` | `0` → `1` | W3 | fallback stable packs |
| `GRIHA_TOOL_DEFERRAL_MAX_TOOLS` | `24` | W3 | lazy schemas |
| `GRIHA_EDIT_REFLECTION` | `1` | W3 | отключает retry loop |
| `GRIHA_EDIT_MAX_RETRIES` | `3` | W3 | loop limit |
| `GRIHA_RUN_QUEUE_MAX_PENDING` | `32` | W3 | per-session limit |
| `GRIHA_RUN_QUEUE_MAX_PENDING_GLOBAL` | `500` | W3 | global limit |
| `GRIHA_REPO_MAP` | `1` | W3 | map off |
| `GRIHA_REPO_MAP_TOKENS` | `800` | W3 | budget |
| `GRIHA_MODEL_HARNESS` | `off` | W4 | `off|shadow|on` |
| `GRIHA_HOOKS` | `shadow` | W4 | `off|shadow|enforce` |
| `GRIHA_MESSAGE_BUILDERS` | `0` → `1` | W4 | custom context off |
| `GRIHA_AUTOMATION_ENABLED` | `0` | W4 | owner/tenant opt-in |
| `GRIHA_AUTOMATION_MODE` | `shadow` | W4 | runner shadow/enforce |
| `GRIHA_AUTOMATION_MAX_BUDGET_USD` | `1` | W4 | per-run default |
| `GRIHA_GOALS` | `0` | W4 | goals opt-in |
| `GRIHA_GUARDIAN_MODE` | `off` | W5 | `off|shadow|enforce` |
| `GRIHA_GUARDIAN_MAX_RISK` | `0.25` | W5 | auto threshold |
| `GRIHA_GUARDIAN_MIN_CONFIDENCE` | `0.8` | W5 | confidence |
| `GRIHA_GUARDIAN_DAILY_USD` | `0.5` | W5 | budget |
| `GRIHA_PLUGINS` | `0` | W5 | plugin opt-in |
| `GRIHA_PLUGIN_TIMEOUT_MS` | `5000` | W5 | max 30s |
| `GRIHA_LIVE_TRANSPORT` | `ws` | W5 | `ws|webrtc` |
| `GRIHA_LIVE_WEBRTC_ENABLED` | `0` | W5 | optional |
| `GRIHA_URL_CONTEXT` | `1` | W6 | off |
| `GRIHA_URL_MAX_BYTES`/`TIMEOUT_MS` | `2097152`/`10000` | W6 | SSRF limits |
| `GRIHA_ACP_ENABLED` | `0` | W6 | ACP backends |
| `GRIHA_SUBAGENTS` | `0` | W6 | subagents |
| `GRIHA_SUBAGENT_MAX_DEPTH` | `1` | W6 | recursion guard |
| `GRIHA_SUBAGENT_MCP` | `0` | W6 | MCP in child off |
| `GRIHA_CONNECTORS_V2` | `0` | W7 | new connectors off |
| `GRIHA_MEMORY_CONSOLIDATION` | `0` | W7 | memory opt-in |
| `GRIHA_MEMORY_DAILY_USD` | `0.2` | W7 | memory budget |
| `GRIHA_KANBAN_ENABLED` | `0` | W8 | kanban opt-in |
| `GRIHA_WATCH_ENABLED` | `0` | W8 | watch opt-in |
| `GRIHA_QA_RUNNER` | `0` | W8 | QA harness opt-in |

*Новые флаги читаются через helper с fail-safe (`false` при `0/off/false`), фиксируются в `deploy/griha-ai.env.example` и тестируются в `config.test.ts`.*

## 3.4. Capability/роль матрица (сводно)

| Capability | owner | admin | employee | member | viewer |
|---|---:|---:|---:|---:|---:|
| `runtime.manage` | ✅ | ✅ | — | — | — |
| `policy.manage` | ✅ | — (по умолчанию) | — | — | — |
| `workspace.checkpoint` | ✅ | ✅ | свои | — | — |
| `workspace.manage`/pins | ✅ | ✅ | свои | — | — |
| `plan.approve` | ✅ | ✅ | — | — | — |
| `evals.run` | ✅ | — | — | — | — |
| `hooks.manage` | ✅ | ✅ | — | — | — |
| `automation.manage` | ✅ | ✅ | свои/room | — | — |
| `goal.manage` | ✅ | ✅ | свои | — | — |
| `plugins.manage` | ✅ | — | — | — | — |
| `permissions.manage` | ✅ | — | — | — | — |
| `acp.manage` | ✅ | — | — | — | — |
| `connectors.manage` | ✅ | ✅ | — | — | — |
| `memory.consolidate` | ✅ | — | — | — | — |
| `kanban.manage` | ✅ | ✅ | свои | — | — |
| `watch.manage`/`qa.run` | ✅ | — | — | — | — |

*На сервере всегда проверяются и capability, и tenant/room resource ownership; «✅» — только верхняя граница, не отмена resource checks.*

## 3.5. Тестовая матрица и команды

| Уровень | Что покрывает | Команда/файлы | Gate волны |
|---|---|---|---|
| Unit pure | policy/runtime/workspace/protocol/context formulas, cron, URL, memory rank, decisions | `npm test -w @griha/<pkg>`; `tsx --test <file>` | каждый commit |
| Store/API | миграции, tenant isolation, CRUD, approvals, queues, hooks, automations, connectors, ACP | `npm test -w @griha/secretary-data`; `npm test -w @griha/api` | W gate |
| Integration replay | SSE/WS sync, out-of-order/duplicate/reconnect, worker lease/restart, checkpoint restore | `apps/api/src/{sync-routes,run-queue,workspace-checkpoints}.test.ts` | W1-W3 gate |
| Security | SSRF, shell patterns, hook narrowing, guardian/high risk, subagent intersection, webhook HMAC, secrets/redaction, path escape | `apps/api/src/{security-*,guardian,acp,connectors,memory}.test.ts`; `packages/policy` | обязательно |
| E2E/PWA | Plan/Act UI, approvals/guardian display, automations, skills, plugins, tasks/progress, mobile no-overflow | `npx playwright test e2e/secretary.spec.ts`; `e2e/mobile.spec.ts` | W2+ |
| Bench/evals | mock/live quality, pairwise, cost caps, memory/room/tool categories | `npm run eval:all`; `npm run eval:quality -- --suite mock/live` | W2+ и перед релизом |
| Migrations/rollback | `schema_meta`, additive DDL, retention cleanup, flag off | `packages/secretary-data/src/*migration*.test.ts`; `scripts/restore-drill.ts` | перед W gate |
| Perf | repo map, compaction, queue latency, sandbox timeout, WS/voice latency | micro-bench + `scripts/load-test.ts`; targets в разделах | W3+/W5 |

**Команда полного gate перед каждым merge в `main`:**
```
npm run build && npm run typecheck && npm run lint && npm test && npx playwright test e2e/secretary.spec.ts && npx playwright test e2e/mobile.spec.ts && bash scripts/doc-check.sh && git diff --check
```
(где `npm test` — workspace tests; для тяжёлых live/Docker evals — отдельный явный запуск с budget cap, не в каждом commit).

## 3.6. Stage gates / release checklist

1. **W1 gate:** sandbox + execpolicy в `shadow` проходят security-тесты; на staging с реальным bwrap/container — `enforce` для новых tools; baseline cache/cost снят; approvals/audit не ослаблены.
2. **W2 gate:** reconnect/checkpoint/Plan-eval зелёные; progressive skills не раздувают prompt; live benchmark запускается с budget cap; feature flags off/on проверены.
3. **W3 gate:** compaction overflow/lossless тест; edit reflection не оставляет частичных записи; очередь переживает рестарт; deferred tools не расширяют execution gate; repo map budget/read-only pins.
4. **W4 gate:** model roles/cost ledger; hooks narrow-only; automations HMAC/budget/exclusive; goals CB; всё за флагами, default off/shadow.
5. **W5 gate:** guardian shadow→enforce только low-risk; plugins worker crash containment; approval/actionHash; voice fallback; usage/task UI mobile.
6. **W6 gate:** URL SSRF; ACP mock/subprocess/cancel/approval; subagent limits/intersection; remote executor revoke; tenant tests.
7. **W7 gate:** connector signatures/replay/sender deny; memory redaction/scope/citations/budget; Telegram existing tests не сломаны.
8. **W8 gate:** worktree isolation/dependencies/cleanup; watch no self-loop/approval; QA harness sandbox/allowlist; всё owner opt-in.
9. **Финальный gate:** все 29 U `adopted/deferred/rejected` с причиной; 69 ID имеют финальный статус; фактические KPI vs прогноз; `doc-check` и тесты зелёные; rollback-дrill выполнен.

## 3.7. Наблюдаемость и retention (сводно)

- **События:** durable `EventEnvelope` для всех пользовательских состояний; transient — только live; PWA/Sync cursor; event payload redacted.
- **Audit action names:** `runtime.*`, `policy.*`, `checkpoint.*`, `plan.*`, `automation.*`, `goal.*`, `hook.*`, `plugin.*`, `guardian.*`, `acp.*`, `connector.*`, `memory.*`, `kanban.*`, `watch.*`, `qa.*`.
- **Метрики:** `sandbox_denied_total`, `policy_decisions_total`, `cache_hit_rate`, `checkpoint_created_total`, `compaction_tokens_saved`, `queue_wait_ms`, `automation_failures_total`, `subagent_cost_usd`, `memory_consolidation_cost_usd`, `connector_rejected_total`, `acp_errors_total`.
- **Retention:** все временные таблицы (checkpoints/restores, violations, eval_runs/results, automation_runs/steps, hook_invocations, guardian_reviews, url_fetch_cache, memory_consolidation_runs, qa_runs, watch events) получают cleanup в `cleanupRetention` с отдельными env; файлы artifacts/worktrees удаляются вместе со строками и проверяются на path safety.
- **Секреты:** `app_secrets`/vault; не логируются; `redactData`/`redactString` на trace/obs; guardian/LLM evidence — только redacted/args hash; ACP/connector/plugin env — secretRefs.

## 3.8. Математические константы (единый источник)

| Параметр | Значение | Где/смысл |
|---|---:|---|
| Вес риска `Risk(R)` | `1 - 0.7*(R/10)` | priority `P` |
| `F(T)`/`C(E)` | `0.4+0.6*T/10` / `0.6+0.4*E/10` | priority |
| Guardian max risk | `0.25` | auto-approve only <= |
| Guardian min confidence | `0.8` | auto-approve only >= |
| Policy order | `forbidden > prompt > allow` | strictest |
| Compaction soft/hard | `0.50 / 0.85` | `context-policy.ts` |
| Compaction target/keep | `0.20 / 0.20` | U09 |
| Tool output cap | `24_000 bytes / 200 lines`, keep recent `2` | `context-policy.ts` |
| Queue pending default | `32` session / `500` global | U02 |
| Queue backoff | `min(300000, base * 2^attempt)` | U02 |
| Queue lease | `30s` + heartbeat | turns/background_jobs |
| Checkpoint task snapshot | `256KB` max | U08 |
| Repo map default | `800` tokens | U13 |
| Memory rank | `log1p(usage) * exp(-ageDays/30) * (0.5+importance/10) * confidence` | U18 |
| URL/guard limits | 2MB / 10s / 3 redirect | U28 |
| Subagent depth/children | `1` (v1) / `5` | U16 |
| Forecast caps | Q 12%, C 30%, S 75%, V 35% | `ADOPTION-ALGORITHM` |

## 3.9. Definition of Done для каждого U (шаблон проверки)

- [ ] Типы/Zod/таблицы/миграция добавлены и покрыты unit-тестом.
- [ ] API/события/worker/queue/feature-flag интегрированы; tenant/capability проверены.
- [ ] Security: policy/approval/sandbox/redaction/audit; нет обхода через hook/plugin/subagent/guardian.
- [ ] Failure modes: timeout/cancel/retry/backoff/overflow/partial failure documented+тест.
- [ ] Тесты: unit + API + security + e2e/mock; performance где заявлено.
- [ ] Документация (`docs/*`, `.env.example`, README при необходимости) обновлена.
- [ ] Rollout: default off/shadow, метрики, rollback flag, retention.
- [ ] В `IMPLEMENTATION-BACKLOG.md`/`COMPETITOR-ADOPTION.md` статус обновлён.

---

## 3.10. Точки вставки в существующий код (фактические якоря)

| Файл/символ | Где сейчас | Что меняем | Волна |
|---|---|---|---|
| `apps/api/src/app/turns/context-builder.ts` `buildDialogueContext` | строка 243 | `operationMode`, plan/profile rules, skills catalog/triggers, repo map/pins, deferred tool groups, memory episodic recall, message builders | W2–W4/W6 |
| `context-builder.ts` `historyMessages` | строка 184 | durable boundary + compaction summary_json, repo/context tail; не ломать cache prefix | W3 |
| `context-builder.ts` `maybeSummarizeDialogue` | строка 596 | оставить sync extractive fallback; worker вызывает async structured compaction | W3 |
| `context-builder.ts` `staticSystemPrompt` | строка 158 | role/harness-совместимый prompt, room/agent priority; security-блок не перезаписывается | W2/W4 |
| `apps/api/src/app/turns/worker.ts` `TurnWorker` | строка 151 | зависимости policy/runtime/workspace/hooks/guardian/queue/compaction | W1–W5 |
| `worker.ts` `tick` | строка 269 | dispatch automations/goals/watch/background jobs, lease/heartbeat, stale recovery | W3/W4/W8 |
| `worker.ts` `buildContext` / `executeTurn` | строки ~700 / 2566 | перед provider call: hooks, plan/agent mode, compaction/overflow recovery, repo map cache, role routing | W2–W4 |
| `worker.ts` `executeTool` / `processToolBatch` | строки ~939 / 2106 | единый security pipeline (capability→policy→hooks→approval/guardian→budget→runtime→audit), enable_tools, skill_read, plan tools, checkpoints | W1–W5 |
| `worker.ts` `executeCliTool` | строка ~2037 | runtime/sandbox + policy + budget; не запускать host без runtime в enforce | W1 |
| `worker.ts` `executeJob` | строка 802 | kinds `automation_run`, `goal_step`, `subagent_run`, `memory_extract`, `memory_consolidate`, `eval_run`, `qa_run`, `kanban_task` | W2–W8 |
| `apps/api/src/app/turns/provider-call.ts` `runProviderCall` | строка 131 | role/harness, cache policy/usage/cost, budget reserve, policy errors | W1/W4 |
| `apps/api/src/app/turns/token-efficiency.ts` | строки 4/21/66 | новые флаги/роли/`cachePolicyVersion`; совместимость `resolveProviderRoleForTurn` | W1/W4 |
| `apps/api/src/app/turns/tool-packs.ts` `resolveStableToolPack` | строка 74 | deferred groups/visibility/`enable_tools`, deterministic order | W3 |
| `packages/secretary-data/src/store.ts` `SCHEMA_SQL` | строки ~70–980 | новые таблицы/колонки/индексы по §3.1 | W1–W8 |
| `store.ts` конструктор/`ensureColumn`/`schema_meta` | строки ~1780–1930 | additive migrations, ensureColumn, marker-транзакции, retention cleanup | W1–W8 |
| `store.ts` `createTurn/claimNextTurn/relevant` | строки ~4896/4923/5070 | `accepted_at/priority/max_attempts`, RunQueue admission/backpressure/requeue | W3 |
| `store.ts` `createApproval/decideApproval/consumeApproval` | строки ~6856–6940 | permission profiles/guardian evidence/actionHash intersection | W5 |
| `apps/api/src/app/config.ts` `SecretaryAppConfig`/`resolveSecretaryConfig` | строки ~8–120 | новые флаги/лимиты §3.3 | W1–W8 |
| `apps/api/src/app/index.ts` route mount/meta | строки ~140–220 | mount runtime/policy/workspaces/plans/evals/hooks/automations/goals/plugins/permissions/url/acp/subagents/connectors/memory/kanban/watch/qa; `meta.features` | W1–W8 |
| `apps/api/src/routes/app/approvals.ts` | `GET /`, `POST /:id/decide` | guardian review info, combined decision; ручное решение сохраняется | W5 |
| `apps/api/src/routes/app/sync.ts` | `snapshot/stream/commands` | durable/transient, cursor, runId/queuePosition, operationMode/planId | W2/W3 |
| `packages/client-runtime/src/sync-client.ts` | `SyncClient` | contiguous cursor, buffer, snapshot resync, localStorage cursor | W2 |
| `apps/secretary/src/app.ts` | `SYNC_EVENT_TYPES:161`, `subscribeConversation:757`, `subscribeTurn:1125` | cursor V2, новые события/экраны/plans/progress | W2–W8 |
| `apps/secretary/src/app.ts` live voice | `handleLiveMessage:1481`, `startLiveVoice:1607` | transport fallback, metrics/state, WebRTC optional | W5 |
| `apps/secretary/src/screens/thread.ts` `threadComposerModel` | ~2487 (app.ts) | plan/act, progress chips, approvals/guardian UI | W2/W5 |
| `packages/skills/src/{types,parse,discover,format,policy}.ts` | exports | triggers/resources/progressive metadata/inject cap | W2 |
| `packages/cli-tools/src/{service,executor,types}.ts` | `invoke`, `runCliAction`, `CliAction` | runtime/policy/policy-check/sandbox args, approval; manifest backward-compatible | W1 |
| `packages/secretary-core/src/index.ts` | типы/capabilities/`ROLE_CAPABILITIES` | новые capabilities/OperationMode/Plan/AgentProfile/Goal/Permission/Subagent types | W1–W6 |
| `packages/observability/src` | `helpers.ts`/`redact.ts`/`query.ts` | новые метрики, redaction новых полей, usage/queue/guardian spans | W1–W8 |

**Правило вставки:** если строка-якорь сдвинулась после предыдущих волн — ориентироваться на имя символа/функции, а не только номер строки; тест/smoke после каждого шага обязателен. Никаких прямых правок `dist/`; всё через `src/` и `npm run build`.

---

# Часть IV. Аудит плана: 5 циклов улучшения

Аудит проверяет 6 осей: (1) бизнес-логика/ценность, (2) математика/формулы/деньги, (3) код/библиотеки/технологии, (4) безопасность/governance, (5) полнота/исполнимость, (6) тесты/rollback/метрики. В каждом цикле фиксируем находки, исправления в плане и повторную проверку.

### Цикл 1. Бизнес-логика и границы ответственности
**Найдено:**
- В черновике фигурировала отдельная `session_run_queue`, хотя `turns` уже имеет lease/attempts/idempotency, а `background_jobs` — durable job-очередь; две очереди для одного turn дали бы drift и двойной claim. **Исправлено:** `RunQueue` — абстракция над `turns` + `background_jobs`, новые колонки additive, отдельной дублирующей таблицы нет.
- U19 не фиксировал, где хранить шаги automation и как runner выполняет `agent`-шаг; это оставляло место для импровизации. **Исправлено:** добавлена `automation_steps`, `automation_runs` ссылается на runner/шаги, выполнение идёт через `background_jobs` + `@griha/workflows` step executor, с budget/approval.
- Риск, что custom agent/room rules/plan instructions переопределят security/room policy; **Исправлено:** иерархия приоритетов зафиксирована в §1.7: security/policy/approval неперезаписываемы; custom agent только сужает tools/capabilities; plan mode whitelist серверный.
- Риск hooks/guardian/plugins обойдут `forbidden`; **Исправлено:** явный порядок §1.7 (policy → hooks narrowing → approval/guardian), guardian never widens, plugin worker не security boundary.
**Повторный аудит:** бизнес-цепочки W1-W8 не конфликтуют; ownership/tenant/capability определены.

### Цикл 2. Математика, формулы, деньги и прогнозы
**Найдено:**
- Семантика cache tokens была неоднозначной (`cache_hit_tokens` = read? write входит в input?), из-за чего стоимость могла считаться неверно. **Исправлено:** канонические определения в U10: `inputTokens` — общий вход; `cacheReadTokens` — чтение из кэша; `cacheWriteTokens` — запись; `uncachedInputTokens = max(0, input - cacheRead - cacheWrite)`; `cost` по трём ставкам; неизвестные ставки → `estimated=true`, не 0.
- Single-flight консолидации памяти мог гоняться между worker'ами. **Исправлено:** partial unique index `WHERE status='running'` на `memory_consolidation_runs(tenant_id,user_id)` + транзакционный захват/lease; при занятом — skip/queue.
- Формулы риска/guardian/бюджета/compaction/rank сведены в §1.6/3.8; убраны произвольные пороги: guardian `0.25/0.8`, compaction `0.5/0.85`, queue `32/500`, backoff capped 300s.
- Прогнозы не дублируют расчёт в коде: ссылка на `ADOPTION-ALGORITHM` caps; план требует калибровку после baseline.
**Повторный аудит:** все формулы ограничены, отрицательные/overflow значения clamp'ятся; деньги считаются через ledger; KPI caps согласованы с алгоритмом.

### Цикл 3. Код, библиотеки и технологии
**Найдено:**
- В черновике предполагались обязательные `web-tree-sitter`, `werift`, Starlark-парсер и Docker для всех сред — зависимостей нет в lock/инфраструктуре, это риск срыва. **Исправлено:** repo map по умолчанию детерминированный regex/import-парсер + optional `web-tree-sitter` (только флаг/установка); policy DSL — JSON/YAML (`yaml` уже доступен в lock, добавляется явно в зависимость `@griha/policy`), без Python/Starlark runtime; cron — собственный pure-TS 5-field parser; WebRTC — optional `werift` только после spike, default WS; ACP — stdio NDJSON без внешних библиотек.
- `buildDialogueContext` синхронный, а summary/repo-map требуют I/O/LLM; **Исправлено:** compaction/repo-map refresh выполняются async в worker/сервисе до сборки; context-builder читает кэш/результат, sync-функции остаются чистыми; fallback extractive синхронный.
- `provider_usage`/миграции уже частично имеют cache-колонки; **Исправлено:** план использует `ensureColumn` и не создаёт дубли; новые колонки только недостающие.
- Sync SSE в текущем коде читает события из store; transient delta нельзя хранить как durable; **Исправлено:** event-bus для transient, durable seq только в БД, клиент не двигает cursor на transient.
**Повторный аудит:** новые зависимости минимальны и опциональны; все пути ложатся в Node/TS/SQLite/Hono/PWA; нет скрытого Python/Rust/Go; performance-бюджеты заданы.

### Цикл 4. Безопасность, tenant-governance, данные и откаты
**Найдено:**
- Не все новые таблицы имели tenant-index/retention; **Исправлено:** §1.4/3.1/3.7 требуют tenant/scope индексы и cleanupRetention; additive migrations/rollback flags.
- Риски SSRF/DNS rebinding, webhook replay, plugin worker, connector auto-approve, memory cross-room, subagent escalation; **Исправлено:** URL policy re-resolve/redirect/private ranges; HMAC timestamp+raw body+replay dedupe/rotation; plugin worker явно не sandbox; connectors default deny/no auto-approve; memory scope/redaction/opt-in; subagent permission intersection/no recursion/MCP off; approval actionHash; hooks narrow-only; sandbox gate.
- Секреты в новых каналах (ACP env, connector tokens, plugin config, guardian evidence) могли попасть в логи/события; **Исправлено:** secretRefs/vault at spawn, redaction/trace/events, max payload; tests.
- Docker/Seatbelt/bwrap availability не гарантирован; **Исправлено:** probe/fallback/fail-closed/host explicit owner+audit.
**Повторный аудит:** security invariants §1.7 не имеют обходных путей; каждый U имеет security/tenant тест и rollback.

### Цикл 5. Полнота, исполнимость, трассируемость
**Найдено при проверке:**
- В каталоге Part I не были явно перечислены `workspace_restores`, `workspace_verify_configs`, `automation_steps`, `messages.restored_from_checkpoint_id`, `memory_consolidation` partial index; **Исправлено:** добавлены в U08/U27/U19/U18 и §3.1.
- U02 упоминал `session_run_queue` в раннем черновике; **Исправлено:** §1.5.2 и U02 используют `turns`+`background_jobs`, `RunQueue` abstraction.
- Проверка покрытия: все 29 U-разделов имеют цель/rules, типы/таблицы, файлы, API/события (где применимо), тесты/acceptance и rollout; все 69 ID замаплены через таблицы W1-W8/Traceability.
- Добавлены финальные чек-лист DoD (§3.9), Stage gates (§3.6), матрица тестов (§3.5) и единые константы (§3.8), чтобы исполнение не требовало догадок.
**Финальная проверка:** 29/29 U; 8/8 волн; 69/69 ID покрыты crosswalk; 0 неоднозначных очередей/форматов; все P0/P1 имеют флаги/rollback; математика/безопасность/tenant проверены.

### Итоговый чек-лист «10 из 10» (design audit)

| # | Критерий | Статус |
|---|---|---|
| 1 | Все 29 U-семейств расписаны до типов/таблиц/файлов/API/тестов/rollback | ✅ |
| 2 | Все 69 исходных ID прослеживаются до U-семейств | ✅ |
| 3 | Бизнес-логика и приоритеты прав/approval не противоречат друг другу | ✅ |
| 4 | Формулы risk/budget/compaction/queue/memory/rank ограничены и единообразны | ✅ |
| 5 | Новые зависимости минимальны/опциональны; основной стек Node/TS/SQLite/Hono | ✅ |
| 6 | Security gates (sandbox→execpolicy→hooks→guardian→approval→budget→audit) обязательны | ✅ |
| 7 | Tenant/user/room scope, redaction, retention, SSRF/webhook/secret rules | ✅ |
| 8 | Data migrations additive, schema_meta, rollback flags, cleanup | ✅ |
| 9 | Тесты/evals/Stage gates/метрики/rollout/rollback для каждой волны | ✅ |
| 10 | План исполним без додумывания; отклонения ведут в audit/пересчёт | ✅ |

**Оговорка:** оценка 10/10 относится к полноте и качеству проектирования плана; фактические KPI/инциденты будут проверены после Stage 0 baseline и первых волн. При отклонении >30% или регрессе качества >3-5 п.п. план пересматривается по тому же 5-цикловому процессу.
