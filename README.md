# Гриша (griha-ai)

**Гриша** — self-hosted персональный AI-ассистент: Telegram-бот, PWA-интерфейс, API, база знаний, долгоживущие workflow, инструменты для работы с компьютером и контур наблюдаемости **Evolution**. Проект живёт в одном монорепозитории (npm workspaces + Turborepo), но на сервере работает как отдельные процессы.

> Актуальное состояние: **2026-12-24**. Основной рантайм — TypeScript/Node.js, PWA — vanilla TypeScript + собственные browser-бандлы, хранение бизнес-данных — одна SQLite-база `secretary.sqlite`.

## Что умеет Гриша

- **Диалог и задачи** через PWA и Telegram: чат, пространства и комнаты с ролями, приватностью, приглашениями, ветками обсуждений и read state, голос, вложения, напоминания, календарь, задачи, расходы, счета, CRM, документы.
- **Единый каталог инструментов** (`@griha/tool-catalog`) и маршрутизация (`@griha/decision-core`): PWA и Telegram используют общие контракты инструментов и capability-политики.
- **Память и база знаний в одной SQLite**:
  - `memory_items` + FTS5 (`memory_fts`);
  - `knowledge_documents` + FTS5 (`knowledge_fts`);
  - дедупликация и read-before-overwrite для памяти;
  - **без векторной памяти, embeddings и `sqlite-vec`**.
- **Knowledge import из чата**: файл `.md/.txt/.pdf` сохраняется целиком (до 500 000 символов текста) и импортируется в базу знаний инструментом `knowledge_import`; отдельные инструменты — `knowledge_save/list/search/read/delete`.
- **Интернет-поиск без DuckDuckGo**: `web_search` работает только через настроенный провайдер — Brave, Tavily или SearXNG. Без провайдера возвращается `web_search_not_configured` (не пустой `ok:true`).
- **In-chat generative UI**: `render_ui` + каталог `@griha/generative-ui` (json-render): KPI-карточки, таблицы, линейные/столбчатые/круговые графики ECharts прямо в сообщении PWA.
- **Workflow**: встроенные сценарии, шаги `tool`, `wait_signal`, `delay`, `approval`, `branch`, сигналы, расписание и сохранение состояния между рестартами.
- **Telegram CLI (`tgcli`)**: подключение аккаунта через диалог (api_id/api_hash/телефон/код/2FA), чаты, сообщения, поиск и отправка с approval; pacing и flood-wait circuit breaker.
- **Установка CLI как инструментов (owner-only)**: `cli_install_prepare` → approval → `cli_install_apply`; GitHub Releases и npm с проверкой checksum/SRI; изолированный `CLI_ROOT`, smoke-тест, манифест действий (`cli_tool_inspect/register`), динамические tools `cli_<app>_<action>` в PWA и `cli_tool_call` в Telegram; секреты только через `secret:NAME`.
- **Доступ к машине и самомодификация (owner-only)**:
  - чтение/запись файлов, поиск, команды, установка пакетов, сервисные операции;
  - защита путей и sanitized env;
  - approval-flow, аудит, `diff_hash`/`base_sha`-проверки;
  - `self_change_proposals`: propose → approve → apply → rollback.
- **Client runtime + sync**: `@griha/client-runtime` с reconnect/backoff, offline-кэшем, snapshot+delta sync, идемпотентными командами; pairing устройств и device scopes.
- **Evolution**: отдельный сервис сбора событий, ошибок, расследований и отчётов; owner-инструменты `evolution_*` доступны из Гриши.
- **PWA**: установимое приложение с адаптивной T3-подобной оболочкой, sidebar/inspector на широких экранах, mobile-layout, push, голосом и виджетами.

## Архитектура

```mermaid
flowchart TB
    subgraph Clients["Клиенты"]
        PWA["apps/secretary — PWA"]
        TG["Telegram-бот + tgcli"]
        MOBILE["Будущий native-клиент / client-runtime"]
    end

    subgraph API["apps/api — Hono BFF"]
        REST["/api/app/*"]
        SYNC["/api/app/sync/*"]
        PAIR["/api/app/auth + /devices"]
        WF["/api/app/workflows + worker"]
        HOST["/api/app/host + approvals"]
        CLIT["/api/app/cli-tools + approvals"]
        MCP["/api/app/app-mcp"]
        STATIC["Статика PWA /app/"]
    end

    subgraph Agent["apps/agent — pi.dev runtime"]
        EXT[".pi/extensions: Telegram, skills, memory, ops"]
        RUNTIME["src/runtime: model, context, memory, skill, learning, security"]
    end

    subgraph Data["Хранение"]
        DB["secretary.sqlite\nmemory/knowledge/tasks/workflows/\ndevices/host/changes"]
        FTS["FTS5: memory_fts,\nknowledge_fts"]
        OBS["JSONL observability\n~/.grish-ai/obs"]
    end

    subgraph Evo["apps/evolution — отдельный сервис"]
        EVO["Collector + investigations API\n/evolution/api/v1/*"]
    end

    PWA --> REST
    PWA --> SYNC
    TG --> EXT
    MOBILE --> SYNC
    REST --> DB
    SYNC --> DB
    WF --> DB
    HOST --> DB
   CLIT --> DB
    DB --> FTS
    EXT --> DB
    EXT --> EVO
    API --> OBS
    Evo --> EVO
```

### Главные архитектурные правила

1. **Сервер владеет состоянием и исполнением.** PWA/Telegram/будущий native-клиент — тонкие клиенты.
2. **Одна SQLite для бизнес-данных Гриши.** Это `secretary.sqlite`; знания, память, задачи, workflow, устройства и host-операции находятся в ней. Evolution — отдельный сервис наблюдаемости со своим хранилищем.
3. **Никакого vector RAG и DuckDuckGo.** Память и знания работают через SQLite FTS5/LIKE + важность/свежесть; поиск в интернете — только через явно настроенный API-провайдер.
4. **Side effects требуют approval.** Запись файлов, команды, установка пакетов, self-change и опасные инструменты проходят через approval и audit.
5. **Skills — процедурная память, а не хардкод промпта.** Скиллы лежат в `packages/skills/skills/*/SKILL.md`; знания пользователя — в `knowledge_documents`.
6. **Всё внешнее — недоверенные данные.** Результаты web/tool/knowledge проходят sanitize/escape; секреты не выводятся в модель и логи.

## Структура репозитория

```text
grihaAi/
├── apps/
│   ├── agent/              # pi.dev агент, Telegram-бот, .pi/extensions, tests
│   ├── api/                # Hono API/BFF, PWA routes, worker, auth
│   ├── secretary/          # PWA (vanilla TS + widgets/runtime bundles)
│   ├── evolution/          # Evolution collector, investigations, reports
│   ├── mini-app/           # Telegram Mini App «Пульт Гриши»
│   ├── mcp-http/           # MCP HTTP helper/service
│   ├── obs-cli/            # CLI чтения observability JSONL
│   ├── render-cli/         # CLI рендера PDF/PPTX
│   └── telegram-cli/       # read-only диагностика Telegram-окружения
├── packages/
 │   ├── cli-tools/          # установка CLI, манифест действий, безопасный executor
 │   ├── client-runtime/     # reconnect, cache, snapshot+delta sync
│   ├── config/             # ~/.grish-ai config helpers
│   ├── core/               # turn loop, policy, tool registry, host policy, evolution helpers
│   ├── decision-core/      # маршрутизация доменов/инструментов
│   ├── generative-ui/      # json-render каталог для render_ui
│   ├── http-client/        # HTTP-инструменты
│   ├── observability/      # JSONL events/telemetry
│   ├── providers/          # BYOK vault, OpenAI-compatible/DeepSeek adapters
│   ├── render-contracts/   # контракты PDF/PPTX
│   ├── render-tools/       # рендер-инструменты
│   ├── report-data/        # данные отчётов/расходов
│   ├── secretary-core/     # доменные типы, роли, capabilities
│   ├── secretary-data/     # SQLite store, migrations, FTS5, repositories
│   ├── shared-types/       # общие типы пакетов
│   ├── skills/             # SKILL.md каталог и discovery
│   ├── stt/                # STT адаптеры
│   ├── telegram-doctor-core/# диагностика Telegram
│   ├── tgcli/              # GramJS Telegram CLI
│   ├── tool-catalog/       # единый каталог инструментов
│   ├── tsconfig/           # общие tsconfig
│   ├── tts/                # TTS адаптеры
│   ├── web-tools/          # web_fetch/web_search
│   ├── widgets/            # Telegram Mini App виджеты
│   └── workflows/          # встроенные workflow и типы шагов
├── deploy/                 # systemd units, env example, update-safe/backup scripts
├── docs/                   # документация (см. ниже)
├── e2e/                    # Playwright e2e
├── scripts/                # eval, load-test, restore-drill, migration, doc-check
├── package.json            # npm workspaces + Turborepo
└── README.md
```

## Быстрый старт

Требования: Node.js 22+ (используется `Promise.withResolvers`), npm, SQLite через `better-sqlite3`.

```bash
npm install
npm run build       # сборка всех packages/apps
npm run typecheck   # tsc --noEmit во всех пакетах
npm run lint        # eslint apps packages
npm test            # все workspace-тесты
```

Проверка документации:

```bash
bash scripts/doc-check.sh
```

### Локальный запуск PWA/API

```bash
export GRISH_AI_HOME="$HOME/.grish-ai"
export GRIHA_SECRETARY_PWA=1
export GRIHA_SECRETARY_WORKER=1
export GRIHA_SECRETARY_DEV=1          # только локально; не включать в production
export GRIHA_MASTER_KEY="$(node -e 'console.log(require("crypto").randomBytes(32).toString("base64"))')"
export GRIHA_MINI_OWNER_IDS=123456789 # ваш Telegram ID / owner

npm run dev -w @griha/api
# PWA: http://localhost:<port>/app/
```

В dev-режиме доступен локальный вход. В production PWA входит по одноразовому pairing-коду из Telegram-бота (`/app`) или по коду, созданному владельцем через `POST /api/app/auth/pair/create`.

### Запуск Telegram-агента

```bash
cd apps/agent
../../node_modules/.bin/pi
# первый запуск: /setup, затем /telegram-setup, /telegram-start
```

Для headless-режима на сервере используется `apps/agent/src/bot.ts` под systemd-юнитом `griha-ai.service`.

## Production / деплой

На сервере работают три независимых процесса:

| Сервис | Назначение |
|---|---|
| `griha-api.service` | API + PWA + turn-worker |
| `griha-ai.service` | headless Telegram-агент |
| `grisha-evolution.service` | Evolution collector/API |

Обновление:

```bash
cd ~/grihaAi
APP_DIR=$HOME/grihaAi ./deploy/update-safe.sh
```

`update-safe.sh` делает snapshot/backup, `npm ci`, build, рестарт сервисов и проверку `/ready`. **Не делайте ручной `git pull` непосредственно перед скриптом**, если хотите, чтобы backup metadata содержала корректный previous SHA; скрипт сам фиксирует состояние.

Проверки после деплоя:

```bash
git rev-parse HEAD
curl -fsS http://127.0.0.1:8787/ready
systemctl --user is-active griha-api.service griha-ai.service grisha-evolution.service
```

`/ready` возвращает `{"ok":true,"status":"ready"}`; `vectorIndex` в проверках больше нет.

## API (основные группы)

Все `/api/app/*` маршруты защищены sesion-cookie, capability-проверкой и (для paired-устройств) device scopes.

### Auth / pairing / devices
- `POST /api/app/auth/pair/create` — owner/admin создаёт одноразовый код (можно привязать `deviceId`/`scopes`).
- `POST /api/app/auth/pair/claim` — обмен кода на session-cookie; создаёт сессию, привязанную к устройству.
- `POST /api/app/auth/dev-login` — только dev.
- `GET/POST/DELETE /api/app/devices` — список, создание и отзыв устройств.
- `POST /api/app/auth/logout`, `GET /api/app/auth/sessions` и revoke-сессии.

### Chat / sync
- `GET/POST /api/app/chat` — список/создание чатов.
- `GET/POST /api/app/chat/:id/messages` — история и отправка сообщения (idempotency key).
- `GET /api/app/chat/:id/events` — SSE событий чата.
- `GET /api/app/sync/snapshot/:conversationId` — snapshot + cursor.
- `GET /api/app/sync/stream/:conversationId` — SSE с `afterSeq`/`Last-Event-ID`.
- `POST /api/app/sync/commands` — `send_message`, `cancel_turn` с idempotency key.

### Знания и память
- `GET/POST /api/app/memory`, `GET/PATCH/DELETE /api/app/memory/:id` — лексическая память.
- `GET /api/app/knowledge?q=...`, `POST /api/app/knowledge`, `GET/DELETE /api/app/knowledge/:id` — база знаний.
- `knowledge_import`, `knowledge_save`, `knowledge_list`, `knowledge_search`, `knowledge_read`, `knowledge_delete` — инструменты PWA/Telegram.

### Workflow
- `GET /api/app/workflows`, `GET /api/app/workflows/:id`, `POST /api/app/workflows/:id/cancel`, `POST /api/app/workflows/:id/signal`.
- `GET/POST /api/app/workflows/schedules` — интервальные расписания запуска workflow.
- Встроенные workflow: `coffee_sales_report`, `knowledge_brief`, `knowledge_brief_confirm`, `task_overview`, `task_overview_confirm`, `self_reflection`.

### Host / self-change (owner-only)
- `GET /api/app/host/operations` — журнал операций.
- `GET /api/app/host/proposals`, `POST /api/app/host/proposals`, `GET /api/app/host/proposals/:id` — предложения изменений.
- Инструменты: `host_list_dir`, `host_read_file`, `host_search_files`, `host_write_file`, `host_exec`, `host_install_package`, `host_self_propose`, `host_self_apply`, `host_self_rollback`, `host_operations_list`.

### CLI tools (owner-only)
- `GET /api/app/cli-tools` — список установленных CLI и их действий.
- `POST /api/app/cli-tools/approvals` — создать route-approval, привязанный к точному payload (`{planId, planHash}` + `allowUnverified` при необходимости / `{app, manifestHash}` / `{app, action, args}`); одобряется через `/api/app/approvals/:id/decide`.
- `POST /api/app/cli-tools/plans` — подготовить установку из GitHub/npm; `GET /plans/:id`, `POST /plans/:id/apply` (с `approvalId`).
- `GET /apps/:app`, `POST /apps/:app/register`, `PUT /apps/:app/config`, `POST /apps/:app/update`, `POST /apps/:app/rollback`, `DELETE /apps/:app`, `POST /apps/:app/enable|disable`, `POST /invoke`.
- Инструменты: `cli_install_prepare`, `cli_install_apply`, `cli_tools_list`, `cli_tool_describe`, `cli_tool_inspect`, `cli_tool_register`, `cli_tool_config`, `cli_tool_update`, `cli_tool_rollback`, `cli_tool_remove`, `cli_tool_enable`, `cli_tool_disable`, `cli_tool_call` + динамические `cli_<app>_<action>`.
- Подробно: [docs/CLI-TOOLS.md](docs/CLI-TOOLS.md).

### MCP
- `GET/POST /api/app/app-mcp` — JSON-RPC `initialize`, `tools/list`, `tools/call`.
- Доступные tools: knowledge, tasks list, memory search, workflow list, host operations.
- Контрольный `/mcp` в API-контуре остаётся отдельным endpoint-ом.

### Прочее
- `/api/app/providers*`, `/api/app/secrets*`, `/api/app/tasks*`, `/api/app/reminders*`, `/api/app/widgets*`, `/api/app/push*`, `/api/app/voice*`, `/api/app/connectors*`, `/api/app/finance*`, `/api/app/search`, `/api/app/digest`, `/api/app/audit`, `/api/app/usage`, `/api/app/meta`.

## Память и знания

### Что хранится в `secretary.sqlite`
- `users`, `tenants`, `sessions`, `pair_codes`, `client_devices`;
- `conversations`, `conversation_members`, `messages`, `turns`, `turn_events`, `conversation_events`;
- `memory_items`, `memory_fts`;
- `knowledge_documents`, `knowledge_fts`;
- `tasks`, `reminders`, `notifications`, `push_subscriptions`;
- `workflow_runs`, `workflow_steps`, `workflow_signals`, `workflow_schedules`;
- `host_workspaces`, `host_operations`, `self_change_proposals`;
- `cli_install_plans`, `cli_apps`, `cli_app_versions`;
- `app_approvals`, `audit_events`, `provider_usage`, `app_secrets`, `providers`, `widgets`, `finance_*`, `attachments` и др.

### Правила памяти
- Память ищется через FTS5/BM25 с fallback на `LIKE`; ранжирование — importance/recency.
- Повторная запись того же текста обновляет существующую запись (дедупликация), сохраняя provenance источников.
- Векторные таблицы и embeddings не используются; старые таблицы `memory_vec*`/`memory_embeddings` в существующей БД могут остаться, но код их не читает.
- `knowledge_documents` принадлежат tenant/user; в группах используются только групповые/разрешённые данные.
- Длинные инструкции не вшиваются в системный промпт: их импортируют в knowledge и читают по запросу.

## Workflow

Workflow выполняет фоновый `TurnWorker`; состояние сохраняется в `workflow_runs`/`workflow_steps` и переживает рестарт процесса.

Шаги:
- `tool` — безопасный read-only инструмент (`task_list`, `memory_search`, `knowledge_*`, `coffee_sales_sellers`, `evolution_list_errors`, `evolution_logs_query`);
- `wait_signal` — ожидание именованного сигнала (`workflow_signal`);
- `delay` — пауза до `wait_until`;
- `approval` — создаёт approval и ждёт решение owner (`approved`/`rejected`);
- `branch` — условный переход: `when: "$state.<key>"` или `"false"` пропускает следующий шаг.

Примеры встроенных сценариев:
- `coffee_sales_report` — рейтинг продавцов 6.7 Coffee;
- `knowledge_brief` — поиск по базе знаний;
- `knowledge_brief_confirm` — поиск + ожидание `confirm`;
- `task_overview` / `task_overview_confirm` — список задач, опционально с approval;
- `self_reflection` — ошибки Evolution + approval для разбора.

Ограничения v1:
- встроенные workflow используют только безопасные read-only tools; side effects требуют явного approval/отдельного инструмента;
- worker один; lease-аренда между несколькими экземплярами пока не реализована;
- пользовательские workflow-скрипты от LLM не исполняются.

## Generative UI (виджеты в сообщении)

- Каталог: `@griha/generative-ui` на `json-render`.
- Компоненты: `Stack`, `Card`, `Heading`, `Text`, `Callout`, `MetricGrid`, `DataTable`, `LineChart`, `BarChart`, `PieChart`.
- Сервер валидирует spec (Zod, лимит 80 KB/80 элементов), нормализует `children`/`props`, отклоняет неизвестные компоненты.
- PWA-рендер: `apps/secretary/src/widgets-renderer.ts` + `griha-widgets.js`; ECharts для графиков, таблица с сортировкой/поиском/пагинацией.
- `messages.ui_json` сохраняет виджет и передаёт его через `/sync` и `/chat` в другие клиенты.
- В Telegram интерактивные графики не рендерятся: `render_ui` fallback возвращает краткий текстовый summary и `webAppUrl`, если задан `GRIHA_APP_BASE_URL`/`GRIHA_PUBLIC_URL`.

## Host Access и Self-Modification

Включено только для owner-ролей. Все опасные действия идут через approval.

### Защита путей и env
- `GRIHA_HOST_ALLOWED_ROOTS` — разрешённые корни (default: `process.cwd()` + `$HOME`).
- `GRIHA_HOST_PROTECTED_PATHS` — дополнительные защищённые пути.
- По умолчанию защищены `.ssh`, `.gnupg`, `~/.config/grisha-evolution`, `.env*`, `secretary.sqlite`, `master.key`, `approvals.sqlite`.
- `host_exec` получает только `sanitizeHostEnv()` (PATH/HOME/USER/LANG/TZ/...); секретные переменные не наследуются. Дополнительные безопасные ключи — `GRIHA_HOST_EXEC_ENV_ALLOW`.

### Device scopes
Устройство из `client_devices` имеет `scopes`:
- `read`, `write`, `chat:read`, `chat:write`, `memory:read`, `memory:write`, `remote.control`;
- host scopes: `host:read`, `host:write`, `host:exec`, `host:install`, `host:self_update`, `host:danger`;
- `*` — полный доступ.
Отозванное устройство теряет сессию сразу. Scopes проверяются в HTTP middleware и при выполнении `host_*` tools из turn-а.

### Self-change lifecycle
1. `host_self_propose` создаёт `self_change_proposals` с `baseSha`, `branch`, `diffHash`, `diffPath`, `tests`, `commands`; при отсутствии `worktreePath` PWA-worker создаёт git worktree/branch.
2. Approval привязан к owner-решению; `host_self_apply` проверяет `base_sha` через `git rev-parse HEAD` и точный SHA-256 diff.
3. После `git apply` запускаются `tests`; при падении выполняется `git apply -R`, proposal → `rolled_back`.
4. `host_self_rollback` откатывает применённый diff; все операции пишутся в `host_operations` и audit.
5. Deploy/restart автоматически не выполняются без отдельного approval.

Ограничение: `host_exec` работает под OS-пользователем процесса Гриши; отдельный OS-пользователь/контейнер/полный sandbox пока не внедрены.

### CLI tools
- `CLI_ROOT` (`GRIHA_CLI_ROOT`, default `<GRISH_AI_HOME>/cli`) защищён от `host_write_file` и других `host_*`.
- `cli_install_prepare` не исполняет код; `cli_install_apply` требует approval и привязан к `planHash`; `cli_tool_register` требует approval и привязан к `manifestHash`; HTTP-маршруты проверяют `actionHash` route-approval и не принимают approval из чата с другим payload.
- Установка идёт в `staging` → проверка sha256/SRI (только HTTPS, streaming-лимит байт, проверка каждого редиректа) → безопасная распаковка (без `..`, symlink, лимитов) → атомарный перенос с backup/restore → `--version`/`--help` smoke-тест; per-slug lock и атомарный claim плана.
- Вызов CLI — `shell: false`, argv из манифеста, изолированный `HOME`/XDG/TMPDIR, только объявленные env/секреты, timeout/abort с kill process group (`cli_cancelled`), redaction секретов, sanitize вывода, проверка SHA-256 бинаря перед invoke/inspect/register/rollback/enable.
- Манифест не может занять зарезервированные имена/коллизии (`cli_tool_name_collision`); динамические tools не перезаписывают статический каталог и не рекламируются в Telegram (там только `cli_tool_call`). `secretRef` фиксируется манифестом: `cli_tool_config` не умеет подменить его на произвольный `secret:NAME`.
- Версия привязана к `host_id` (runtime-id + platform/arch/libc + CLI_ROOT); мутации на чужом host → `cli_host_mismatch`, descriptors фильтруются по host. Отключение сохраняется при update/rollback; удалённые CLI нельзя включить/зарегистрировать; rollback с изменённым контрактом манифеста требует повторный `cli_tool_register`.
- Ограничение v1: установленный бинарь исполняется с правами OS-пользователя Гриши; нет сборки из исходников, интерактивного TTY и полноценной sandbox-изоляции (следующий слой — `runsc`/контейнер).

## Telegram и tgcli

- Telegram-бот работает через `apps/agent` long polling; группы по умолчанию silent-until-configured.
- `/setup`, `/new`, `/status`, `/app` (pairing-код PWA), `/update` (owner) — основные команды.
- `tgcli` (GramJS): подключение аккаунта через диалог; PWA и Telegram ops extension имеют инструменты `tgcli_*`.
- `tgcli_send` использует pacing (минимум 700 мс между отправками + jitter) и flood-wait circuit breaker.
- Telegram ops extension (`apps/agent/.pi/extensions/ops/index.ts`): knowledge, workflows, host read/write/exec/install, self-change tools, `render_ui` fallback.
- Для работы Telegram из РФ используется локальный HTTP(S)-прокси (см. `deploy/griha-ai.service`).

## Evolution

`apps/evolution` — отдельный сервис наблюдаемости:
- collector событий (`ERROR`/`WARNING`/`INFO`), дедупликация error groups;
- авто-расследования по `ERROR`/`CRITICAL`, ручные investigations;
- analysis reports и API `/evolution/api/v1/*` (status/errors/investigations/reports/logs/logs/sql);
- owner-инструменты Гриши: `evolution_start_investigation`, `evolution_get_investigation`, `evolution_get_report`, `evolution_list_errors`, `evolution_logs_query`, `evolution_logs_sql`.

Конфиг LLM Evolution лежит на сервере в `~/.config/grisha-evolution/evolution.env` (`EVOLUTION_LLM_API_KEY` / `DEEPSEEK_API_KEY`). Если ключ невалиден, расследования падают `llm_http_401`; это не ошибка Core-Гриши. После изменения ключа перезапустить `grisha-evolution.service`.

## PWA и client runtime

- `apps/secretary` собирается в `dist/app.js`, `styles.css`, `griha-runtime.js` (бандл `@griha/client-runtime`) и `griha-widgets.js` (ECharts/json-render renderer).
- PWA использует `GrihaSyncClient`: snapshot + delta, offline-кэш в `localStorage`, reconnect/backoff, idempotent commands.
- Адаптивная оболочка:
  - мобильный: compact layout + bottomnav;
  - широкий экран (`>=900px`): sidebar;
  - `>=1280px`: sidebar + content + inspector.
- Страницы/разделы: чат, пространства и комнаты (роли, приглашения, ветки, read state), задачи, память, провайдеры, виджеты, approvals, jobs, connectors, environments, skills, finance, members, assignments, search, digest, devices, workflows, host/self-changes, settings.
- Мобильные e2e: `npx playwright test e2e/mobile.spec.ts`.

## Конфигурация (основные переменные)

Полный список — в `deploy/griha-ai.env.example`.

| Переменная | Назначение |
|---|---|
| `GRISH_AI_HOME` | каталог данных (`~/.grish-ai` по умолчанию) |
| `GRIHA_SECRETARY_PWA=1` | включает PWA/API-маршруты `/api/app/*` и `/app/` |
| `GRIHA_SECRETARY_WORKER=1` | фоновый turn-worker в API-процессе |
| `GRIHA_SECRETARY_DEV=1` | dev-login/dev-tick; **только локально** |
| `GRIHA_MASTER_KEY` | 32-byte key для шифрования провайдерских ключей/секретов |
| `GRIHA_MINI_OWNER_IDS` / `config.ownerUserId` | owner Telegram ID |
| `GRIHA_APP_URL` / `GRIHA_APP_BASE_URL` | публичный URL PWA для ссылок/pairing |
| `GRIHA_AGENT_RUNTIME=1` | включает runtime-подсистемы pi.dev-агента |
| `GRIHA_WEB_TOOLS_ENABLED=1` | включает `web_fetch`/`web_search` |
| `GRIHA_WEB_SEARCH_PROVIDER` | `auto|brave|tavily|searxng` |
| `GRIHA_WEB_SEARCH_BRAVE_KEY` / `GRIHA_WEB_SEARCH_TAVILY_KEY` / `GRIHA_WEB_SEARCH_SEARXNG_URL` | ключи/адрес поискового провайдера |
| `GRIHA_HOST_ALLOWED_ROOTS` | разрешённые корни host-доступа |
| `GRIHA_HOST_PROTECTED_PATHS` | дополнительные защищённые пути |
| `GRIHA_HOST_EXEC_ENV_ALLOW` | дополнительные разрешённые env-ключи для `host_exec` |
| `GRIHA_CLI_ROOT` | каталог установленных CLI (default: `<GRISH_AI_HOME>/cli`) |
| `GRIHA_CLI_LIBC` | переопределение libc (`glibc`/`musl`) при выборе ассета |
| `GRIHA_RUNTIME_ID` | стабильный id runtime для привязки CLI к хосту |
| `GRIHA_VAPID_PUBLIC_KEY` / `GRIHA_VAPID_PRIVATE_KEY` / `GRIHA_VAPID_SUBJECT` | Web Push |
| `GRIHA_STT_*` / `GRIHA_TTS_*` / `GRIHA_PIPER_*` | голосовые провайдеры |
| `GRIHA_MINI_APP_URL` / `GRIHA_BOT_USERNAME` | Telegram Mini App / ссылки |
| `GRIHA_TRUSTED_PROXY_HOPS` | доверие X-Forwarded-For за reverse proxy |
| `EVOLUTION_LLM_API_KEY` / `DEEPSEEK_API_KEY` | LLM для Evolution (в `evolution.env`) |

Правило секретов: API-ключи и токены не коммитятся; для PWA-пользовательских ключей используется зашифрованный `app_secrets`, для `tgcli` — зашифрованные секреты в SQLite.

## Безопасность

- Capability-таблица `/api/app/*` (`apps/api/src/app/auth/permissions.ts`) + device scopes; viewer/member ограничения; audit denies.
- Prompt-injection boundary: внешние результаты оборачиваются/санитизируются (`sanitizeForAgent`, `wrapExternalContent`), подозрительные маркеры блокируются.
- Approval-flow: `app_approvals`, `actionHash`, consume-once, expiry; опасные host/self-change действия требуют owner approval.
- Host policy: allowlist roots, protected paths, sanitized exec env, `argv` без shell по умолчанию, base/diff hash checks.
- CLI policy: owner-only, device scopes (`host:install`/`host:exec`/`host:read`), route-approval binding по каноническому payload, plan/manifest hash binding, checksum/SRI, HTTPS+stream limits, safe archive extraction, isolated HOME/env, declared-only secretRef, secret redaction, binary SHA-256 tamper check, `host_id` matching, reserved-name/collision protection.
- Web SSRF/DNS-политика, CSP, secret redaction, rate limiting, retention cleanup.
- MCP endpoint: `/api/app/app-mcp` с JSON-RPC; авторизация через app session/capabilities.
- В production не включать `GRIHA_SECRETARY_DEV=1`; не давать `host:danger` недоверенным устройствам.

## Тестирование

```bash
npm run build
npm run typecheck
npm run lint
npm test
bash scripts/doc-check.sh
npm run test:e2e
```

Полезные точечные команды:

```bash
npm test -w @griha/api
npm test -w @griha/agent
npm test -w @griha/core
npm test -w @griha/secretary-data
npm test -w @griha/workflows
npm test -w @griha/client-runtime
npm test -w @griha/decision-core
npm test -w @griha/cli-tools
npx tsx --test apps/api/src/sync-routes.test.ts apps/api/src/device-scope.test.ts apps/api/src/workflow-approval.test.ts
npx playwright test e2e/mobile.spec.ts
```

Что покрыто: auth/pairing/devices/scopes, sync/idempotency/reconnect, memory FTS/dedupe, knowledge import/API/tools, workflows (approval/signal/delay/branch/schedule), host policy/approval, CLI install/manifest/invoke/update/rollback/security, PWA widgets/mobile layout, Telegram/tgcli, providers, Evolution collector/investigations, retention/security.

## Известные ограничения и следующий фокус

- **Host sandbox:** `host_exec` работает под OS-пользователем процесса; отдельный OS-пользователь/контейнер и полный sandbox — следующий шаг.
- **CLI sandbox:** установленные CLI выполняются с правами OS-пользователя Гриши; нет сборки из исходников, интерактивного TTY и сетевой/файловой изоляции уровня `runsc`/контейнера (следующий шаг). Telegram v1 вызывает CLI через `cli_tool_call` с approval на каждый вызов.
- **Workflow:** один worker без lease-аренды; встроенные workflow read-only; пользовательские workflow-скрипты не исполняются.
- **MCP:** выставлены не все инструменты Гриши; нужен расширенный MCP-реестр и scopes.
- **Telegram rich UI:** fallback — текст + ссылка на PWA, а не нативные интерактивные графики.
- **Native mobile:** отдельного React Native/Nitro-приложения пока нет; PWA + `client-runtime` — база для будущего клиента.
- **Поиск:** `web_search` требует настроить Brave/Tavily/SearXNG; без ключа возвращает `web_search_not_configured`.
- **Evolution:** нужен валидный LLM-ключ в `evolution.env`; иначе investigations завершаются `llm_http_401`.
- **Деплой:** последние изменения в `main` требуют `update-safe.sh` и live smoke на VPS.

## Документация

| Документ | Тема |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Общая архитектура и принципы |
| [docs/SECRETARY-PWA.md](docs/SECRETARY-PWA.md) | PWA/API, память, инструменты, системный промпт |
| [docs/TOKEN-EFFICIENCY.md](docs/TOKEN-EFFICIENCY.md) | Prompt cache, компакция контекста, tool packs и экономия токенов |
| [docs/COMPETITOR-ADOPTION.md](docs/COMPETITOR-ADOPTION.md) | Оценка конкурентов, adoption backlog и rejection log |
| [docs/ADOPTION-ALGORITHM.md](docs/ADOPTION-ALGORITHM.md) | Алгоритм отбора, единый реестр технологий, прогнозы и 5-круговой аудит |
| [docs/IMPLEMENTATION-BACKLOG.md](docs/IMPLEMENTATION-BACKLOG.md) | Итоговый функционал к внедрению по волнам W1-W8 |
| [docs/MASTER-IMPLEMENTATION-PLAN.md](docs/MASTER-IMPLEMENTATION-PLAN.md) | Детальный исполняемый план: типы, таблицы, API, тесты, rollout и аудит циклов 1-5 |
| [docs/REMOTE-EXECUTOR.md](docs/REMOTE-EXECUTOR.md) | Удалённый executor: регистрация, claim/result, sandbox-исполнение |
| [docs/CLI-TOOLS.md](docs/CLI-TOOLS.md) | Установка CLI, манифест действий, executor и безопасность |
| [docs/GENERATIVE-UI.md](docs/GENERATIVE-UI.md) | `render_ui`, json-render каталог, ECharts |
| [docs/TGCLI.md](docs/TGCLI.md) | Telegram CLI: setup через чат и инструменты |
| [docs/EXTERNAL-API-SECRETS.md](docs/EXTERNAL-API-SECRETS.md) | Пользовательские API-секреты и одноразовые ключи |
| [docs/SECURITY.md](docs/SECURITY.md) | Security-периметр, approvals, sandbox, injection |
| [docs/ROBUSTNESS.md](docs/ROBUSTNESS.md) | Надёжность, ретраи, лимиты, restore |
| [docs/ORCHESTRATION.md](docs/ORCHESTRATION.md) | Durable orchestration и runtime |
| [docs/WORKFLOWS.md](docs/WORKFLOWS.md) | Workflow, шаги, approval, расписание |
| [docs/KNOWLEDGE.md](docs/KNOWLEDGE.md) | База знаний и knowledge tools |
| [docs/TELEGRAM-BOT.md](docs/TELEGRAM-BOT.md) | Telegram-бот, группы, топики, голос |
| [docs/WORKSPACES.md](docs/WORKSPACES.md) | Workspace/firm bindings, skills, topic policy |
| [docs/LEARNING.md](docs/LEARNING.md) | Learning loop и skill proposals |
| [docs/OBSERVABILITY.md](docs/OBSERVABILITY.md) | JSONL-события и `griha-obs` |
| [docs/REPORT_DATA.md](docs/REPORT_DATA.md) | Отчётные данные и расходы |
| [docs/SYSTEM_UPDATE.md](docs/SYSTEM_UPDATE.md) | Self-update агента |
| [docs/MINI-APP.md](docs/MINI-APP.md) | Telegram Mini App и виджеты |
| [docs/RUNBOOK.md](docs/RUNBOOK.md) | Операционный runbook и backup/restore |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Принятые архитектурные решения |
| [docs/EXTENSIONS.md](docs/EXTENSIONS.md) | Справочник расширений и складов |
| [docs/TECHNICAL-SPECIFICATION-GRIHA.md](docs/TECHNICAL-SPECIFICATION-GRIHA.md) | Техническая спецификация |

Исторические аудиты, планы и отчёты — в `docs/archive/`, `docs/audit/`, `docs/plans/`; это не актуальное состояние кода.

## Лицензия

Проект развивается как приватный self-hosted проект; сторонние зависимости сохраняют свои лицензии. При переносе идей из открытых проектов (например, T3 Code) используйте собственный брендинг и соблюдайте их лицензии/товарные знаки.
