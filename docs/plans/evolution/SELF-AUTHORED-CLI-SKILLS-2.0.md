# Self-Authored CLI Skills 2.0 — детальный план усиления

**Статус:** реализовано (backend/runtime/API/tools/tests); см. раздел «20. Реализация»  
**Дата:** 2026-12-28  
**Цель:** превратить текущий прототип `skill_create/skill_run/skill_delete` в надёжную систему, где Гриша сам создаёт отдельные CLI-навыки, тестирует их, версионирует, использует внутри себя и удаляет без накопления мусора.

---

# 0. Короткий план

## 0.1. Что делаем

1. **Оставляем продуктовую идею:** навык = отдельный CLI-пакет (manifest + код + тесты + версия), который Гриша создаёт, тестирует, активирует, вызывает и удаляет.
2. **Берём от Cloudflare Codemode:**
   - один code-mode инструмент (`run_skill_code`/`run_code`) вместо серии одиночных tool-call-ов;
   - lazy discovery (`search`/`describe`) внутри sandbox, а не раздувание prompt;
   - stateless executor + durable runtime;
   - durable log + abort-and-replay для approval;
   - snippets (сохранённые рецепты) и generic connectors (OpenAPI/MCP/custom).
3. **Берём от DeepSeek Harness:**
   - строгий typed-контракт инструмента: input schema, canonical output schema, render отдельно от value;
   - единый execution pipeline: pre-execute → approval → guards → execute → post-execute → result;
   - fail-closed approval (`allowed-once`);
   - честный sandbox с отчётом `full|partial` enforcement;
   - credentials как ссылки, резолв на каждую операцию;
   - scoped registries, plugin lifecycle, честные failure codes.
4. **Наш уникальный слой:**
   - генерация отдельного CLI-приложения из captured calls / OpenAPI / manifest;
   - self-authored registry + версии + rollback + delete/prune;
   - модель может сама создать черновик навыка, но активация/удаление/write проходят политику и аудит.
5. **Убираем слабые места текущего прототипа:**
   - Node child process с env-секретом заменяем на sandbox + host secret broker/HTTP bridge;
   - добавляем output schema validation и truncation;
   - добавляем code mode, чтобы модель не упиралась в 5 итераций;
   - добавляем durable execution log/replay/approval/rollback;
   - добавляем retention/prune, scopes, audit и deletion без «хвостов».

## 0.2. Волны внедрения

| Волна | Что делаем | Гейт |
|---|---|---|
| 0 | Зафиксировать контракт v2, инвентаризация текущего WIP, тестовые фикстуры | manifest/schema/failure taxonomy зафиксированы |
| 1 | Registry + versions + scopes + delete/prune/rollback + API/tools | create/test/activate/supersede/rollback/delete покрыты тестами |
| 2 | Единый tool pipeline + typed output + policy/guards/approval + limits | все skill-вызовы идут через общий pipeline |
| 3 | Real sandbox + host secret broker + network policy | секрет не попадает в CLI/лог; network/FS ограничены |
| 4 | Code mode/PTC runner + lazy search/describe + generated TS SDK | один sandbox run выполняет много операций; итерации main turn не растут |
| 5 | Durable execution log + pause/replay + rollback + snippets/recipes | write pause/approve/replay и rollback работают; нет дублей side effects |
| 6 | OpenAPI/MCP connectors + миграция coffee + Evolution/observability + rollout | 6.7 Coffee и минимум 2 других API работают через навыки |

## 0.3. Критерий 10/10

- Гриша сам создаёт навык из документации/токена/успешных вызовов.
- Навык — отдельный пакет с версией, тестами, manifest, output schema и CLI entrypoint.
- В prompt попадает только короткий каталог; подробные схемы загружаются по требованию.
- Большая задача разбивается на subagents и/или выполняется одним code-mode запуском, а не длинной цепочкой tool-call-ов.
- Любой вызов навыка проходит общие policy/approval/timeout/audit/limits.
- Write-операции не выполняются без approval; replay не дублирует уже выполненные шаги.
- Удаление навыка удаляет версии, файлы, динамические descriptors и pending runs; старые версии не копятся.
- Секреты не попадают в код, prompt, stdout, stderr, audit или logs.
- Все сценарии проверены на local mock API, реальном read-only API и двух разных API.

---

# 1. Текущее состояние и разрыв с целевым

> **Исторический раздел.** §1.1–§1.2 описывают состояние ДО реализации 2.0 и не являются перечнем открытых задач. Актуальное состояние — в коде: `executor.ts` (env allowlist, broker), `packages/skills/src/cli-skills.ts` (prune/retention).

## 1.1. Что уже есть в WIP

Локально реализован базовый вертикальный срез:
- `packages/skills/src/cli-skills.ts` — генератор пакета, `tool.yaml`, `SKILL.md`, `package.json`, `bin/<name>.mjs`, `tests/cases.json`, версионирование;
- `apps/api/src/app/cli-skills/manager.ts` — create/list/show/test/run/delete, запись в `cli_skills`, запуск через `execFile`, удаление каталога;
- `apps/api/src/app/turns/worker.ts` — инструменты `skill_create`, `skill_list`, `skill_show`, `skill_test`, `skill_run`, `skill_delete`;
- `packages/tool-catalog` и `packages/decision-core` — описания и manifest-записи инструментов;
- `packages/secretary-data/src/store.ts` — таблицы `cli_skills`, `cli_skill_runs`, методы версий/удаления/запусков;
- `apps/api/src/self-skills.test.ts` — локальный mock-тест create → run → version → delete и PWA tool loop.

Это хороший мостик, но **не 10/10**.

## 1.2. Чего не хватает

| Проблема сейчас | Последствие | Что делаем |
|---|---|---|
| `execFile(node, entrypoint)` с очисткой env — не sandbox | CLI может читать host FS, наследовать окружение, делать сетевые вызовы | настоящий sandbox + host broker |
| ~~GRIHA_SKILL_SECRET передаётся в env дочернего процесса~~ (закрыто) | секрет доступен процессу и потенциально утечке | host-side secret broker / egress proxy |
| Нет output schema validation | модель получает что угодно, ошибки ломают данные | `output.schema` + canonical JSON |
| Нет единого tool pipeline | policy/approval/timeout размазаны | pre/guard/execute/post/result pipeline |
| Модель вызывает `skill_run` по одному | main turn упирается в 5 итераций | `run_skill_code` / PTC code mode |
| Нет lazy discovery внутри sandbox | все операции надо передавать в prompt/серию вызовов | `search`/`describe` + generated TS SDK |
| Write-операции просто отклоняются | нельзя безопасно выполнять mutation | approval + pause/replay + revert |
| Нет durable execution log | нет replay/audit/rollback | `cli_skill_executions` + `cli_skill_execution_log` |
| Нет rollback/prune/retention | версии и файлы копятся | lifecycle статусов, prune, cleanup job |
| Нет scopes/workspace isolation | навыки tenant-wide без гранулярности | tenant/workspace/user/agent scope |
| Нет OpenAPI/MCP адаптеров | только captured calls/ручной manifest | generic connectors |
| Нет строгого failure taxonomy | модель не понимает, что исправить | стабильные error codes |
| Нет output truncation/artifact store | большие ответы раздувают prompt | model result cap + artifacts |

---

# 2. Принципы, которые берём

## 2.1. От Cloudflare Codemode

- **Code-as-action:** модель пишет программу, которая оркестрирует операции, а не делает десятки одиночных tool-call-ов.
- **Lazy discovery:** `search`/`describe` внутри sandbox; prompt содержит только короткий каталог.
- **Stateless executor / durable runtime:** executor запускает код, runtime хранит execution log, approvals, snippets.
- **Network isolation by default:** sandbox не имеет прямого `fetch`; всё через host bindings/connectors.
- **Abort-and-replay:** write-операция с approval останавливает run; после approval код переигрывается, а уже выполненные read-шаги берутся из лога.
- **Snippets как курируемые рецепты:** удачные сценарии сохраняются отдельно от raw connectors; не каждая удачная программа автоматически становится вечным навыком.
- **Connectors как единый слой интеграции:** custom / MCP / OpenAPI.
- **Output shaping:** модель получает сжатый результат; полный результат хранится в durable log/артефакте.

## 2.2. От DeepSeek Harness

- **Строгий `ToolDefinition`:** schema входа, canonical schema выхода, отдельный render, timeout, host mode, pure presentation.
- **Единый pipeline:** `tools/pre-execute` → approval → monotonic guards → `tools/execute` → `post-execute` → `result`.
- **Fail-closed approval:** отсутствие/ошибка answerer-а = `unavailable` = запрет; grant только `allowed-once`.
- **Cancel через `exec.signal`:** все долгие операции обязаны корректно завершаться при отмене.
- **Честный sandbox:** режимы `read-only` / `workspace-write` / `danger-full-access`, отдельно отчёт `full|partial`, сеть/процессы отдельно.
- **Credentials как `CredentialRef`:** конфиг/навык хранит только ссылку; значение резолвится на операцию; rotation без рестарта.
- **Scopes и layered registries:** навыки/инструменты видны в пределах scope; есть ограничения/переопределения.
- **PTC runtime:** `run_code` + типизированные bindings всех доступных tools + quota/subcall limits + structured failure taxonomy.
- **Plugin lifecycle:** установка/удаление возможностей — привилегированная операция с версиями, проверкой совместимости и approval.
- **Skills — это инструкции, а не capability:** их загрузка не даёт прав; исполнение отдельно.

## 2.3. Наш собственный принцип

Навык — это **управляемый артефакт**:

```text
артефакт (CLI-пакет) != инструкция (SKILL.md) != connector (host execution) != snippet (сохранённый сценарий)
```

- Артефакт хранит код, manifest, тесты, версию, hash.
- Connector/runtime исполняет операции через host bridge.
- `SKILL.md` — компактная инструкция для модели, загружается по требованию.
- Snippet — сохранённый удачный сценарий вызовов, а не новый пакет.

---

# 3. Целевая архитектура и потоки данных

## 3.1. Компоненты

```mermaid
flowchart LR
  subgraph Client["PWA / Telegram / API"]
    U[Пользователь]
    PWA[PWA / Mini App]
  end

  subgraph Core["Grisha Core"]
    TW[TurnWorker]
    DP[Decision / Tool Pipeline]
    SUB[Subagent Manager]
    CM[Code Mode / Skill Program Runner]
    REG[CLI Skill Registry]
    POL[Policy / Approval / Audit]
    EV[Evolution Telemetry]
  end

  subgraph Runtime["Skill Runtime"]
    SM[CliSkillManager]
    EX[Sandbox Executor]
    LOG[Durable Execution Log]
    ART[Artifact Store]
    BR[Host Secret / HTTP Broker]
  end

  subgraph Storage["SQLite + FS"]
    DB[(secretary.sqlite)]
    PKG[(cli-skills packages)]
    FILES[(artifacts)]
  end

  subgraph External["External"]
    API1[6.7 Coffee API]
    API2[Other APIs / MCP]
    SEC[(AppSecretVault)]
  end

  U --> PWA --> TW
  TW --> DP --> REG
  TW --> SUB
  TW --> CM
  DP --> POL
  REG --> SM
  CM --> SM
  SUB --> SM
  SM --> EX
  EX --> BR
  BR --> SEC
  BR --> API1
  BR --> API2
  SM --> LOG --> DB
  SM --> ART --> FILES
  SM --> PKG
  SM --> DB
  TW --> EV
  POL --> DB
```

## 3.2. Поток создания навыка

```mermaid
flowchart TD
  A[Пользователь: инструкция/документация/токен<br/>или успешные http_request] --> B[Secret capture / AppSecretVault<br/>токен -> secret:NAME]
  B --> C[Discovery:<br/>captured calls / OpenAPI / MCP / explicit operations]
  C --> D[Sanitize calls:<br/>убрать Authorization/токены/PII]
  D --> E[Generator:<br/>manifest v2 + CLI + SKILL.md + tests + fixtures]
  E --> F[Validation:<br/>schema, hosts, SSRF, secret scan, path policy]
  F --> G{Policy}
  G -->|read-only прототип| H[Sandbox test:<br/>mock + read-only smoke]
  G -->|write/опасный| I[Approval owner/admin]
  I --> H
  H --> J{Тесты прошли?}
  J -->|нет| K[rejected / needs_fix<br/>ошибки агенту]
  J -->|да| L[Version create:<br/>draft -> tested -> active]
  L --> M[Old active -> superseded]
  M --> N[Register dynamic operations / TS SDK]
  N --> O[Audit + Evolution event<br/>skill.created / skill.activated]
```

## 3.3. Поток вызова навыка

```mermaid
sequenceDiagram
  participant Model as Модель
  participant Worker as TurnWorker / Tool Pipeline
  participant Code as Code Mode Sandbox
  participant Runtime as Skill Runtime
  participant Broker as Secret/HTTP Broker
  participant Vault as AppSecretVault
  participant API as External API
  participant Log as Durable Log/Artifacts

  Model->>Worker: run_skill_code({ code }) или skill_run(...)
  Worker->>Worker: pre-execute: scope, capability, allowlist, SSRF, plan
  Worker->>Worker: approval (если write) / guard
  Worker->>Code: execute program with typed bindings
  Code->>Runtime: skills.search/describe / skill.operation(args)
  Runtime->>Runtime: allocate seq, check execution log
  alt read operation
    Runtime->>Broker: resolve secretRef + perform HTTP (host-side)
    Broker->>Vault: resolve ref per operation
    Vault-->>Broker: secret value (never sent to sandbox)
    Broker->>API: request
    API-->>Broker: response
    Broker-->>Runtime: JSON result
    Runtime->>Log: record args/result
    Runtime-->>Code: typed result
  else write operation
    Runtime->>Log: record pending + pause
    Runtime-->>Worker: status=paused, executionId, pending
    Worker-->>Model: pause result
    Note over Worker,Model: пользователь утверждает
    Model->>Worker: approve(executionId)
    Worker->>Runtime: replay execution from log
    Runtime->>Log: replay prior applied calls
    Runtime->>Broker: execute approved write
    Broker->>API: write
    API-->>Broker: result
    Runtime->>Log: applied + complete
    Runtime-->>Model: final result
  end
  Worker->>Log: audit / Evolution telemetry
```

## 3.4. Лимиты и управление

```mermaid
flowchart TD
  T[Main turn<br/>maxIterations = 5] --> S[SubagentLimitManager<br/>per subagent]
  T --> C[Skill code-mode run<br/>timeout / output / subcalls]
  S --> S2[Subagent own limits<br/>iterations/toolCalls/tokens/time]
  C --> E[Sandbox limits<br/>CPU/RAM/FS/egress/stdout]
  S2 --> E
  S2 --> R[Shared Turn/Workspace quota]
  C --> R
  R --> AUD[Stop / cancel propagation / audit]
```

## 3.5. Жизненный цикл навыка

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> testing: skill_test
  testing --> rejected: tests/policy failed
  testing --> active: tests passed + policy
  active --> superseded: newer version activated
  active --> deprecated: user/admin
  superseded --> active: rollback
  active --> deleted: skill_delete
  superseded --> deleted: skill_delete
  deleted --> [*]
  rejected --> [*]
```

## 3.6. Жизненный цикл исполнения

```mermaid
stateDiagram-v2
  [*] --> running
  running --> paused: requires_approval
  running --> completed: result validated
  running --> error: exception/timeout/invalid output
  paused --> running: approve + replay
  paused --> rejected: reject
  completed --> rolled_back: rollback with revert
  error --> [*]
  rejected --> [*]
  rolled_back --> [*]
```

---

# 4. Данные и хранилище

## 4.1. Таблицы

### `cli_skills` (версии навыка)

```text
tenant_id
skill_name
version
scope_type            tenant | workspace | user
scope_id
display_name
description
manifest_json         manifest v2
input_schema_json     aggregate/operations
output_schema_json
status                draft|testing|tested|active|superseded|deprecated|deleted
package_dir
entrypoint
package_hash          sha256
signature             optional
source_type           captures|explicit|openapi|mcp|import
source_meta_json
test_report_json
created_by
created_at
updated_at
PRIMARY KEY (tenant_id, skill_name, version)
```

### `cli_skill_executions`

```text
execution_id
tenant_id
user_id
skill_name
version
operation_id
parent_execution_id
subagent_run_id
status                running|paused|completed|error|rejected|rolled_back
args_hash
result_artifact_id
error_code
limits_json
created_at
started_at
finished_at
```

### `cli_skill_execution_log`

```text
execution_id
seq
connector           skill name / __step
method              operation id / step name
args_json
result_json         null для ephemeral или больших значений
result_artifact_id
requires_approval
replay_policy       replay|reexecute
state               executing|applied|pending|reverted|error
created_at
PRIMARY KEY (execution_id, seq)
```

### `cli_skill_approvals`

Можно переиспользовать `approvals`, но добавить связь:
```text
approval_id
execution_id
seq
skill_name
operation_id
args_hash
status pending|approved|rejected|expired|consumed
decided_by
decided_at
```

### `cli_skill_snippets`

```text
snippet_id
tenant_id
name
description
code
input_schema_json
connectors_json
created_by
created_at
```

### `cli_skill_tests`

```text
test_run_id
tenant_id
skill_name
version
case_name
status
exit_code
report_artifact_id
created_at
```

## 4.2. Файловая структура

```text
~/.grish-ai/
  cli-skills/
    <tenant>/
      <skill>/
        <version>/
          tool.yaml
          SKILL.md
          package.json
          bin/<skill>.mjs
          tests/cases.json
          fixtures/
          CHANGELOG.md
  artifacts/
    skills/<tenant>/<skill>/<version>/...
```

Правила:
- пакет read-only во время исполнения;
- temp dir на запуск; удаляется после;
- секреты только в vault, не в package/artifact логи;
- `package_hash` пересчитывается при активации;
- удаление версии — только внутри root и только по записи registry.

---

# 5. Контракт навыка (manifest v2)

```yaml
schema_version: 2
name: coffee67
display_name: 6.7 Coffee
description: CLI skill for 6.7 Coffee API
base_url: https://app.67coffee.ru
auth:
  type: secret_ref
  secret_ref: secret:API_APP_67COFFEE_RU
  placement: bearer
allowed_hosts:
  - app.67coffee.ru
risk: mixed
runtime:
  kind: node
  version: "1.0.0"
  entrypoint: bin/coffee67.mjs
  command: coffee67
  sandbox: strict
limits:
  timeout_ms: 15000
  max_output_bytes: 256000
  max_tool_calls: 20
  max_parallel_calls: 4
operations:
  - id: sales
    method: GET
    path: /api/agent/v1/sales/sellers
    summary: Продажи по продавцам
    input_schema:
      type: object
      properties:
        storeUuid: { type: string }
        from: { type: string }
        to: { type: string }
      required: [storeUuid, from, to]
    output_schema:
      type: object
      properties:
        items: { type: array }
    risk: read_only
    requires_approval: false
    replay_policy: replay
    cache_ttl_sec: 0
  - id: create_order
    method: POST
    path: /api/agent/v1/orders
    risk: write
    requires_approval: true
    idempotency_key: required
    replay_policy: replay
    revert_ref: cancel_order
provenance:
  source_type: captures
  source_captures: [cap_...]
  generator_version: 2
```

Требования:
- `input_schema` и `output_schema` обязательны для каждой операции;
- `requires_approval: true` для всех не-GET/HEAD операций;
- `allowed_hosts` обязателен и проверяется и на host-стороне;
- `secret_ref` только `secret:NAME`;
- `runtime.sandbox` не может быть `danger-full-access` для self-authored навыков;
- никаких токенов/паролей/секретов в manifest, тестах, `SKILL.md` и fixtures.

---

# 6. Модель-видимые инструменты и API

## 6.1. Инструменты для модели

| Tool | Назначение | Ограничения |
|---|---|---|
| `skill_list` | Короткий каталог доступных навыков (name/description/version) | только scope пользователя; без полных схем |
| `skill_show` | Manifest/SKILL/operations конкретного навыка | lazy load, body bounded |
| `skill_create` | Создать draft из captured calls / OpenAPI / explicit operations | owner/admin; проверка package; draft, не сразу active |
| `skill_test` | Запустить mock/read-only тесты | без write и без реальных секретов в выводе |
| `skill_activate` | Активировать протестированную версию | policy + approval rules; supersede old |
| `skill_rollback` | Вернуть предыдущую active версию | policy + audit |
| `skill_delete` | Удалить навык/версии/файлы | только owner/admin; точное имя/список; audit |
| `skill_run` | Одиночный вызов операции | read-only или через approval; лимиты |
| `skill_run_code` / `run_code` | Sandboxed JS/TS программа с типизированными skill bindings | главный путь для больших задач |
| `skill_search` (в code mode) | Поиск operations/snippets внутри sandbox | не попадает в prompt заранее |
| `skill_describe` (в code mode) | Загрузка TypeScript/schema документации операции | lazy |
| `skill_save_snippet` | Сохранить удачный сценарий как recipe | по политике/approval |

## 6.2. HTTP API

```text
GET    /api/app/skills/cli-skills
GET    /api/app/skills/cli-skills/:name
POST   /api/app/skills/cli-skills/draft
POST   /api/app/skills/cli-skills/:name/test
POST   /api/app/skills/cli-skills/:name/activate
POST   /api/app/skills/cli-skills/:name/rollback
DELETE /api/app/skills/cli-skills/:name
POST   /api/app/skills/cli-skills/:name/run
GET    /api/app/skills/cli-skills/:name/executions
GET    /api/app/skills/cli-skills/executions/:id
POST   /api/app/skills/cli-skills/executions/:id/approve
POST   /api/app/skills/cli-skills/executions/:id/reject
POST   /api/app/skills/cli-skills/executions/:id/rollback
```

Права:
- чтение — пользователь со scope;
- create/draft — owner/admin/workspace admin;
- activate/delete/rollback — owner/admin + approval для sensitive;
- run — пользователь с доступом к навыку; write — только через approval;
- все действия — audit + Evolution событие.

---

# 7. Исполнитель и sandbox

## 7.1. Интерфейс Executor

```ts
interface SkillExecutor {
  run(request: {
    packageDir: string;
    entrypoint: string;
    operation: string;
    params: Record<string, unknown>;
    bindings: SkillBindings;
    limits: SandboxLimits;
    signal: AbortSignal;
  }): Promise<SkillRunResult>;
}
```

Исполнители:

1. **NodeSandboxExecutor** (MVP prod): отдельный процесс/namespace, chroot/контейнер или отдельный uid, read-only package, temp workdir.
2. **ContainerExecutor** (рекомендуемый target): Podman/rootless container, network через proxy only, mount package read-only.
3. **WorkerExecutor** (если захотим удалённый/облачный): аналог Cloudflare Dynamic Worker.
4. **TestExecutor**: локальный mock для unit/e2e.

## 7.2. Политика sandbox

```text
filesystem:
  package: read-only
  workdir: temp-write-only
  host-home: denied
  secrets-dir: denied
network:
  default: deny
  allowed: host-broker only (или allowlist proxy)
process:
  shell: false (execFile argv)
  env: allowlist PATH/LANG/NODE_ENV + one-time run token
  timeout: kill process group
  maxMemory: e.g. 256MB
  maxOutputBytes: 256KB
  maxCpuMs: 15s
```

Отчёт исполнения обязательно содержит:
```json
{
  "sandbox": {
    "mode": "strict",
    "enforcement": "full|partial",
    "filesystem": "read-only+tmp",
    "network": "host-bridge-only"
  }
}
```
Если `enforcement !== "full"` для требуемого strict-режима — fail closed.

## 7.3. Host secret / HTTP broker

Целевая схема:

```text
CLI sandbox
  -> host broker.call({ operation, params })
  -> policy проверяет host/method/secretRef
  -> AppSecretVault.resolveRef(... targetHost)
  -> HTTP client выполняет запрос
  -> результат возвращается CLI
```

- Секрет не передаётся в CLI-процесс и не попадает в env.
- CLI не имеет прямого сетевого доступа.
- Если нужен fallback для MVP: env `GRIHA_SKILL_RUN_TOKEN` (одноразовый токен на execution, не секрет API); CLI обращается к локальному host proxy с этим токеном; прокси сам резолвит secretRef.
- Ротация секрета: новый вызов сразу получает новый секрет.

---

# 8. Code Mode / PTC runtime

## 8.1. Зачем

Сейчас модель делает:
```text
skill_run(sales, { month: 1 })
skill_run(sales, { month: 2 })
...
```
и упирается в лимит итераций.

Целевой режим:
```ts
async () => {
  const periods = await skills.coffee67.timesheet_periods({ storeUuid });
  const months = periods.items.slice(0, 6);
  const batches = await Promise.all(months.map((m) =>
    skills.coffee67.sales({ storeUuid, from: m.start, to: m.end })
  ));
  return batches.reduce((acc, b) => acc.concat(b.items ?? []), []);
}
```

Один `run_skill_code` вместо 6-10 раундов tool-call → model.

## 8.2. Компоненты

- `CodeModeRuntime`:
  - принимает code (JS/TS), executionId, skill bindings;
  - проверяет AST/нормализует код;
  - предоставляет sandbox globals:
    - `skills.search(query)`;
    - `skills.describe(target)`;
    - `skills.run(snippet, input)`;
    - `skills.step(name, fn)`;
    - `skills.<skill>.<operation>(args)`.
- `TypeScriptSDKGenerator`: генерирует типы из manifest всех доступных навыков.
- `SkillBindingsBridge`: каждый вызов binding-а идёт через тот же tool pipeline/policy/approval/log.

## 8.3. Лимиты code mode

- `timeoutMs` (например 60-120s, capped 600s);
- `maxOutputBytes`;
- `maxPendingCalls` (например 128);
- `maxSubCallsPerMinute` (например 1024 / кастом);
- `maxParallelSubCalls` (например 10);
- per-subagent manager остаётся выше;
- main turn iteration limit не увеличиваем.

## 8.4. Failure taxonomy

```text
exception
timeout
abort
invalid-output
output-limit
protocol
sandbox-unavailable
approval-required
replay-divergence
skill-not-found
operation-not-found
policy-denied
```

Все ошибки возвращаются как data (status/error), а не ломают agent loop.

---

# 9. Durable execution, approvals, rollback

## 9.1. Журнал

Перед выполнением skill operation создаётся запись `executing` с seq. После результата — `applied` + result (или artifact ref). При падении между ними запись остаётся `executing` и на replay считается невыполненной.

- `requires_approval` → запись `pending`, выполнение прерывается.
- approve → replay: prior calls `applied` возвращаются из лога; pending-операция выполняется; затем run продолжается.
- reject → terminal `rejected`; уже применённые операции не откатываются автоматически.
- rollback → проход по applied в обратном порядке и вызов `revert` (если объявлен); ошибки revert собираются в отчёт.

## 9.2. Determinism

- Модель обязана оборачивать `Date.now()`, `randomUUID()`, внешние не-idempotent действия в `skills.step(name, fn)`.
- Последовательные вызовы в коде, которые могут упасть в pause, должны быть `await` один за другим; parallel допустим только для read-only операций.
- При divergence возвращается `replay-divergence` с шагом/аргументами, не выполняются побочные эффекты.

## 9.3. Идемпотентность

- write operation содержит `idempotency_key` (required/optional);
- при retry/повторе передаётся стабильный ключ из args/step;
- `skill_run` возвращает runId; повторный вызов с тем же idempotency key не создаёт дубль.

---

# 10. Удаление, версии и retention

## 10.1. Семантика удаления

`skill_delete(name)`:
1. Проверить права (owner/admin) и явное намерение пользователя.
2. Найти все версии по tenant/scope.
3. Если есть pending/active executions — отменить/завершить их (или запретить удаление до завершения).
4. Пометить версии `deleted`.
5. Удалить package dirs в пределах `cli-skills root`.
6. Снять dynamic operations/TS bindings.
7. Записать audit `cli_skill.deleted`.
8. Вернуть список удалённых версий/путей.

При неоднозначном имени/нескольких навыках — вернуть список кандидатов, не удалять молча.

## 10.2. Retention

- держать последние N (например 3) superseded версий;
- drafts/expired tests удалять по TTL (например 7 дней);
- paused executions истекают через 24 часа;
- артефакты/результаты — по классу хранения;
- `prune` — фоновая задача + ручной вызов; всегда audit.

## 10.3. Rollback

- `skill_rollback(name, version?)` активирует предыдущую/указанную версию;
- проверяет hash/наличие файлов/валидность manifest;
- supersede текущую;
- dynamic descriptors обновляются;
- audit `cli_skill.rolled_back`.

---

# 11. Универсальные API connectors

## 11.1. Источники навыка

1. **Captured calls** (`http_request`/skill discovery): sanitize + infer operations.
2. **OpenAPI 2/3**: host-side parse spec → operations, params, schemas; zero prompt tokens for full spec.
3. **MCP**: fetch tools → connector descriptors; sanitize names.
4. **Explicit manifest**: пользователь/агент передаёт base_url + operations.
5. **Existing API skill**: миграция/импорт `api-skills` manifest.

## 11.2. Генерация

```text
source -> normalized ApiOperation[] -> manifest v2 + CLI code + SKILL.md + tests/fixtures
```

Проверки:
- base_url/host allowlist/SSRF;
- secretRef формат;
- write → requires_approval;
- path traversal;
- no secret patterns;
- output schema;
- package hash;
- generated CLI `--validate` и `--list` в sandbox.

## 11.3. Миграция 6.7 Coffee

- `coffee_sales_sellers`, `coffee_timesheet_*` оставить как совместимые, но реализовать через connector/skill `coffee67`.
- После проверки — пометить hardcoded tools deprecated или удалить.
- Никаких hardcoded имён в decision-core для новых API.

## 11.4. Обновление при изменении API

- run fails с `upstream_schema_changed`/`http_404`/`invalid_output`;
- Evolution/аудит фиксирует;
- skill runtime создаёт update proposal (vN+1), тесты/fixtures обновляются;
- для read-only можно auto-activate после зелёных тестов по policy; для write — approval.

---

# 12. Интеграция с subagents и менеджерами лимитов

- Основной turn остаётся с лимитом 5 итераций.
- Большие задачи:
  - `subagent_run` разбивает на 1-4 субагента;
  - или `skill_run_code` выполняет цикл/пагинацию/параллельные read-only вызовы внутри одного sandbox run.
- Каждый субагент имеет `SubagentLimitManager` (итерации, tool-calls, tokens, timeout).
- Каждый skill run имеет `SkillRunLimitManager` (subcalls, timeout, output, memory).
- Общие квоты:
  - max parallel subagents (4);
  - max parallel skill bindings (10);
  - max subcalls/min;
  - cancellation signal распространяется вниз;
  - kill process group при timeout.
- Результаты субагентов возвращаются в родительский turn как структурированные данные; модель собирает ответ/`render_ui`-виджет.

---

# 13. Безопасность и privacy

## 13.1. Угрозы и меры

| Угроза | Мера |
|---|---|
| Секрет в коде/логе/artifact | sanitize, secretRef, запрет raw token в package/audit |
| Prompt injection из API response | wrap untrusted, не переводить в system, bounded context |
| SSRF / DNS rebinding | allowed_hosts + host-side HTTP broker + private IP deny |
| Path traversal | resolve внутри package/root, read-only package, temp workdir |
| Arbitrary command execution | no shell, execFile argv, allowlisted runtime, no host_exec |
| Infinite loop | timeout, cpuMs, kill process group |
| Memory exhaustion | maxOldGenerationSizeMb / cgroup limit |
| Output flood | maxOutputBytes + truncation + artifacts |
| Write side effects | requires_approval + durability/replay + idempotency |
| Supply chain (`npm install`, build scripts) | no automatic install; explicit approval + version check + hash |
| Model self-promotion of bad skill | tests + policy + activation gate; snippets curated |
| Proto pollution | null-prototype bindings, validate `__proto__`/constructor names |

## 13.2. Scopes и права

- Skill scope: `tenant` | `workspace` | `user` (минимум tenant).
- Просмотр/исполнение — согласно scope и capability.
- create/update/delete — owner/admin/workspace admin + policy.
- write operation — approval owner/admin/user according to policy.
- Удаление и rollback всегда пишутся в audit/Evolution.

---

# 14. Наблюдаемость и Evolution

События:
```text
skill.draft.created
skill.test.passed / skill.test.failed
skill.activated
skill.rolled_back
skill.deleted
skill.run.started / skill.run.completed / skill.run.failed
skill.execution.paused / approved / rejected / rolled_back
skill.policy.denied
skill.sandbox.partial
```

Поля:
- tenant/user/workspace;
- skill_name/version/operation;
- execution_id/parent_execution_id/subagent_run_id;
- trace_id/turn_id;
- duration_ms/output_bytes/tokens/cost;
- error_code;
- sandbox enforcement;
- redacted args/result refs.

Evolution findings:
- `skill.test.failed`, `skill.run.failed`, `skill.policy.denied`, `skill.sandbox.partial`;
- investigation can propose update/delete.

---

# 15. Тесты и приёмка

## 15.1. Unit

- manifest v2 validation: secret scan, host allowlist, SSRF, path traversal, write approval, schema;
- version next/rollback/delete/prune;
- output schema validation + truncation;
- policy/guards/approval fail-closed;
- limit manager: iterations/toolCalls/tokens/timeout/parallel;
- execution log: seq/replay/divergence/revert;
- connector OpenAPI/MCP derivation.

## 15.2. Integration

- create from captured calls: server mock returns data; skill draft → tests → active → run;
- create from explicit operations; create from OpenAPI;
- skill code-mode: one program loops over 3 periods, returns aggregated result; main turn completes without `tool_loop_exhausted`;
- write op: pause → approve → replay (prior reads replayed, no duplicate write) → complete;
- reject: no execution; rollback: revert called in reverse order;
- delete: files/DB/dynamic descriptors/pending runs removed; recreate same name works;
- secret never appears in stdout/stderr/logs/db/artifacts;
- sandbox denies file/host/network outside policy.

## 15.3. E2E / Prod smoke

- 6.7 Coffee read-only: create skill from docs/actions, list periods, collect sales/timesheet, render widget; no token in logs;
- second API (mock/public read-only) with different auth (header/Bearer/OpenAPI) works through same layer;
- PWA: «создай навык ...», next turn «используй навык ...», «покажи навыки», «удали навык ...»;
- Evolution gets events and can investigate failures;
- after restart: active skills/versions persist; paused executions expire; cleanup works.

## 15.4. Acceptance metrics

- 0 `tool_loop_exhausted` на сценариях с >5 операциями (code mode/subagents);
- 100% write operations require approval;
- 0 secrets in logs/artifacts/package;
- 100% delete cleanup (no orphan dirs/db active rows);
- p95 skill run < configured timeout; no hung process;
- all tests green; regression suite on API/PWA/secretary-data/core.

---

# 16. План по файлам и модулям

## 16.1. Packages

- `packages/skills/src/cli-skills.ts` — manifest v2, output schemas, package generator, hash, tests, fixtures, version helpers.
- `packages/skills/src/contracts.ts` — `SkillOperation`, `SkillExecution`, failure codes, schemas.
- `packages/skills/src/sandbox.ts` — executor interface/limits/result types.
- `packages/skills/src/code-mode.ts` — SDK generator, AST normalize, code runtime contract.
- `packages/skills/src/connectors/` — OpenAPI/MCP/CLI connectors.

## 16.2. API

- `apps/api/src/app/cli-skills/manager.ts` — lifecycle, registry, package FS.
- `apps/api/src/app/cli-skills/runtime.ts` — execution orchestration, limits, policy bridge.
- `apps/api/src/app/cli-skills/executor.ts` — Node/container/worker executors.
- `apps/api/src/app/cli-skills/secret-broker.ts` — host-side secret/HTTP bridge.
- `apps/api/src/app/cli-skills/approval.ts` — pause/replay/approve/reject/rollback.
- `apps/api/src/app/cli-skills/code-mode.ts` — run_skill_code, search/describe, snippets.
- `apps/api/src/app/cli-skills/openapi.ts`, `mcp.ts` — source import.
- `apps/api/src/app/turns/worker.ts` — only delegates to service/pipeline; remove raw skill logic.
- `apps/api/src/app/turns/context-builder.ts` — short catalog, lazy tool exposure, `run_skill_code` guidance.
- `apps/api/src/routes/app/skills.ts` — HTTP API/approvals/executions.
- `apps/api/src/routes/app/action-center` (если используется) — approvals UI.

## 16.3. Data

- `packages/secretary-data/src/store.ts` — migrations для таблиц/колонок.
- `apps/secretary` — UI управления навыками: список, версии, delete, approvals, snippets (позже).
- `apps/evolution` — `skill.*` события, findings, investigation hooks.

## 16.4. Tool/catalog

- `packages/tool-catalog/src/index.ts` — `run_skill_code`, `skill_activate`, `skill_rollback`, `skill_search/describe` (если внешние), описания.
- `packages/decision-core/src/index.ts` — manifest-записи, каналы, risk/scopes.
- `packages/decision-core/src/tool-packs.ts` + `apps/api/src/app/turns/tool-packs.ts` — pack `skills`.

---

# 17. Feature flags и rollout

Флаги (пример):
```text
GRIHA_CLI_SKILLS_V2=0|1
GRIHA_SKILL_SANDBOX=off|shadow|enforce
GRIHA_SKILL_CODE_MODE=0|1
GRIHA_SKILL_WRITE_APPROVAL=1
GRIHA_SKILL_RETENTION_DAYS=30
```

Порядок:
1. Wave 0–2 выкатываются с `GRIHA_CLI_SKILLS_V2=0` (shadow/тесты), старый путь работает.
2. Wave 3–4 включаются в shadow: сравнение логов/результатов, sandbox только на чтение.
3. Wave 5 включается approval для write; старые write-навыки не активны.
4. Wave 6: миграция coffee + rollout на owner, затем все.
5. Kill switch: `GRIHA_CLI_SKILLS_V2=0` отключает новые tools/pipeline, сохраняет данные и возвращает прежний `api-skills`/hardcoded путь.

Rollback:
- версии навыков неизменяемы, откат — `skill_rollback`;
- миграции SQLite аддитивные;
- package dirs версионированы;
- feature flag отключает new runtime без удаления данных.

---

# 18. Риски и открытые решения

1. **Где исполняется sandbox:** Node child/container/VM — нужно выбрать до Wave 3; рекомендация — rootless container/Podman или bwrap/Seatbelt, fallback read-only Node process с честным `partial`.
2. **Секреты:** host broker vs one-time env token. Целевой — broker; для MVP допускается one-time run token + local proxy.
3. **Автоактивация read-only навыков:** можно после тестов; write/update/delete — approval/owner.
4. **Snippets:** сохранять только по явному действию пользователя/после проверки, не автоматически каждый запуск.
5. **Code mode persistence:** retained REPL vs one-shot execution. Для API-навыков достаточно one-shot; retained state не должен быть durable.
6. **Удаление:** удалять все версии или конкретную? По умолчанию `skill_delete(name)` удаляет все версии; `--version` — одну; история executions/аудита остаётся по retention.
7. **Совместимость с `api-skills`:** мигрировать manifest v1 → v2 постепенно; старые API routes не ломать до Wave 6.
8. **Лимиты:** значения по умолчанию (таймауты/токены/parallel) зафиксировать в конфиге и env; main turn maxIterations не повышать.

---

# 19. Итоговый Definition of Done

- [x] Навык создаётся как отдельный CLI-пакет с manifest v2, кодом, тестами, fixtures и версией.
- [x] Модель видит только короткий каталог; схема загружается лениво.
- [x] Create → test → activate → run → supersede → rollback → delete/prune работают и аудируются.
- [x] Большая задача выполняется одним code-mode запуском и/или субагентами; main turn не упирается в 5 итераций.
- [x] Все skill-вызовы проходят единый pipeline: policy, approval, guards, timeout, redaction, audit, limits.
- [x] Секреты не попадают в CLI/sandbox/логи; используется host broker/credential refs.
- [x] Sandbox реально ограничивает FS/сеть/CPU/RAM/stdout и сообщает enforcement (strict fail-closed; shadow fallback честно помечает partial).
- [x] Write-операции pause → approve → replay без дублей; reject/rollback работают.
- [x] Удаление очищает registry/файлы/dynamic descriptors/pending runs; старые версии не копятся.
- [x] 6.7 Coffee и минимум 2 других API работают через универсальный connector/skill слой.
- [x] Полный набор unit/integration/prod-smoke (mock/local) зелёный; Evolution/audit видит события skill.*.


---

# 20. Реализация (2026-12-28)

## 20.1. Модули

- `packages/skills/src/contracts.ts` — manifest v2 контракты, failure taxonomy, лимиты, JSON-schema валидатор, offline-проверка private hosts.
- `packages/skills/src/cli-skills.ts` — генератор manifest v2 + CLI-пакет (`tool.yaml`, `SKILL.md`, `package.json`, `bin/<name>.mjs`, `tests/cases.json`, `fixtures/sample.json`), валидация, hash, `toolManifestYamlV2`.
- `packages/skills/src/connectors/openapi.ts`, `mcp.ts` — OpenAPI 2/3, MCP tools, импорт v1 manifest и встроенное определение `coffee67`.
- `apps/api/src/app/cli-skills/manager.ts` — registry/lifecycle: draft → testing → tested → active → superseded → rejected/deleted, scopes `tenant|workspace|user`, rollback, delete с отменой paused executions, prune (retention), connectors/coffee seed.
- `apps/api/src/app/cli-skills/runtime.ts` — исполнение операций и code-mode, durable execution log, replay/divergence, approval pause/approve/reject, rollback с revert_ref, idempotency, snippets, лимиты и ошибки.
- `apps/api/src/app/cli-skills/broker.ts` — host-side secret/HTTP broker: `secret:NAME` резолвится на каждую операцию, host allowlist, SSRF, redaction, output schema validation, response/output limits.
- `apps/api/src/app/cli-skills/executor.ts` — sandbox executor через `@griha/runtime` (Seatbelt/bwrap/container), stdio JSON-RPC мост, `GRIHA_SKILL_SANDBOX=off|shadow|enforce`, fail-closed в enforce, честный `SandboxReport` (`full|partial`), очистка env, kill process group, timeout/output/memory лимиты.
- `apps/api/src/app/cli-skills/pipeline.ts` — единый pipeline skill-вызовов: policy, scope, guards, redaction, audit.
- `apps/api/src/app/cli-skills/artifacts.ts` — artifact store для больших результатов/durable log.
- `apps/api/src/routes/app/cli-skills.ts` — HTTP API `/api/app/skills/cli-skills/*` (draft/test/activate/rollback/delete/run/code/executions/approve/reject/rollback/prune/snippets).
- `apps/api/src/app/turns/worker.ts` — tools `skill_create/list/show/test/activate/run/run_code/save_snippet/list_snippets/rollback/delete`, делегирование `coffee_*` в `coffee67` при наличии active skill.
- `packages/secretary-data/src/store.ts` — таблицы `cli_skills`, `cli_skill_runs`, `cli_skill_executions`, `cli_skill_execution_log`, `cli_skill_approvals`, `cli_skill_snippets`, `cli_skill_tests`, `cli_skill_artifacts`.

## 20.2. Флаги

| Флаг | Значение |
|---|---|
| `GRIHA_CLI_SKILLS_V2=0` | kill switch: исполнение/создание/активация/snippets отключены; list/show/delete/prune доступны |
| `GRIHA_SKILL_SANDBOX=off\|shadow\|enforce` | sandbox режим (по умолчанию `shadow`; в `enforce` при недоступном backend — fail-closed `sandbox-unavailable`) |
| `GRIHA_SKILL_CODE_MODE=0` | отключить `skill_run_code`/snippets |
| `GRIHA_SKILL_WRITE_APPROVAL=0` | запрет write-операций (fail-closed; approval нельзя отключить) |
| `GRIHA_SKILL_KEEP_SUPERSEDED`, `GRIHA_SKILL_DRAFT_TTL_DAYS`, `GRIHA_SKILL_RETENTION_DAYS` | retention для `prune` |
| `GRIHA_SKILL_CODE_*` | лимиты code mode (timeout/output/pending/subcalls/parallel/memory) |

## 20.3. Тесты

- `packages/skills/src/cli-skills.test.ts` — manifest v2, валидация, fixtures, JSON schema.
- `packages/skills/src/connectors/connectors.test.ts` — OpenAPI/Swagger/MCP/v1-import/coffee67.
- `apps/api/src/cli-skills-v2.test.ts` — lifecycle/scopes/secret hygiene/prune/delete, write approval + idempotency + rollback, code-mode + snippets + limits, code-mode pause/replay/divergence, sandbox fail-closed/shadow/env isolation, connectors.
- `apps/api/src/cli-skills-routes.test.ts` — HTTP API routes, OpenAPI/MCP draft, отмена paused executions при delete.
- `apps/api/src/self-skills.test.ts` — сквозной PWA tool loop: create → test → activate → run → delete и один `skill_run_code` на несколько вызовов.
