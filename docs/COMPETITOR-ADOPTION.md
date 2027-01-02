# Оценка конкурентов и adoption-реестр Гриши

> **Статус:** живой документ. Обновляется после каждого разбора конкурента или изменения решения по заимствованию.
> **Дата создания:** 2026-12-25.
> **Назначение:** единый стандарт, по которому мы оцениваем чужие агентские проекты и фиксируем, что именно хотим забрать в Гришу, что уже взяли и что сознательно не берём.
> **Алгоритм отбора и единый реестр технологий:** [docs/ADOPTION-ALGORITHM.md](ADOPTION-ALGORITHM.md).
> **Итоговый функционал к внедрению:** [docs/IMPLEMENTATION-BACKLOG.md](IMPLEMENTATION-BACKLOG.md).

---

## 1. Как пользоваться документом

1. Перед разбором нового конкурента заполнить **карточку конкурента** и таблицу скоринга.
2. Каждую идею, которую хотим взять, занести в **Adoption backlog** отдельной строкой с ID.
3. У строки обязательно должны быть:
   - источник и ссылка на код/документацию;
   - что именно берём (паттерн, контракт, алгоритм, UX, не «весь проект»);
   - куда это ляжет в Грише;
   - польза, сложность, риск;
   - тесты и критерий приёмки;
   - решение: `proposed | accepted | in_progress | adopted | rejected | deferred`.
4. Если идею решили не брать — запись остаётся в **Rejection log** с причиной. Это защищает от повторного обсуждения того же самого.
5. После реализации пункт переводится в `adopted` со ссылкой на коммит/PR и тесты.

### Правила заимствования

- Берём **архитектурные идеи, контракты, алгоритмы, UX-паттерны**, а не копируем проект целиком.
- Код с открытой лицензией переносим только с проверкой лицензии и сохранением атрибуции; по умолчанию переписываем под TypeScript/Node-архитектуру Гриши.
- Не ломаем продуктовые отличия Гриши: Telegram + PWA + голос + комнаты + multi-tenant RBAC + approvals/audit + память.
- Любая идея проходит через фильтр: «улучшает качество/безопасность/стоимость/UX Гриши, не размывая продукт и не утяжеляя деплой».

---

## 2. Рубрика оценки конкурента

Оценка по каждому измерению: **0–5**, где 0 — отсутствует/опасно, 5 — эталон.

| Измерение | Что оцениваем | Вес |
|---|---|---:|
| **P1. Продуктовая близость** | Насколько продукт решает задачи Гриши/близкого пользователя | 15% |
| **P2. Каналы и UX** | Web/PWA/mobile/Telegram/voice, доступность, простота | 10% |
| **P3. Agent loop и события** | turn lifecycle, events, replay/reconnect, streaming, approvals/steer | 15% |
| **P4. Контекст и память** | prompt layout, compaction, cache, memory tiers, skills/triggers | 15% |
| **P5. Инструменты и sandbox** | tool runtime, workspace, изоляция, лимиты, remote execution | 15% |
| **P6. Безопасность** | risk analyzers, approvals, secrets, audit, multi-tenant isolation | 10% |
| **P7. Автоматизация и интеграции** | cron/events/webhooks, MCP/ACP, workflows, бюджеты | 10% |
| **P8. Зрелость и эксплуатация** | тесты, наблюдаемость, деплой, документация, лицензия | 10% |

### Шкала

- **0** — нет или небезопасно.
- **1** — идея/прототип.
- **2** — базовая реализация, много ограничений.
- **3** — рабочая реализация, есть что улучшать.
- **4** — сильная реализация, пригодная для переноса идей.
- **5** — эталон, из которого можно брать архитектуру и контракты.

### Решение по заимствованию

| Ситуация | Решение |
|---|---|
| Высокая польза, низкий/средний риск, не дублирует наше | `accepted` → в backlog с высоким приоритетом |
| Высокая польза, высокий риск/сложность | `proposed` → поэтапный план, сначала интерфейс/прототип |
| Идея уже реализована у нас лучше | `rejected` + запись в Rejection log |
| Не подходит продукту/ломает архитектуру | `rejected` + причина |
| Зависит от другого этапа | `deferred` + номер зависимого пункта |

---

## 3. Реестр конкурентов

| Конкурент | Ссылка | Статус | Дата | Ключевой вывод |
|---|---|---|---|---|
| **OpenHands** | https://github.com/OpenHands/OpenHands · https://github.com/OpenHands/software-agent-sdk | **разобран** | 2026-12-25 | Эталон по event replay, sandbox, skills progressive disclosure, planning, ACP, automations и security analyzers для coding-агентов; брать паттерны, не замену продукта |
| **Pipecat** | https://github.com/pipecat-ai/pipecat | частично (voice) | 2026-12-24 | InterruptionFrame, commit только произнесённого текста, WebRTC > WebSocket для production голоса |
| **LiveKit Agents (`agents-js`)** | https://github.com/livekit/agents-js | частично (voice) | 2026-12-24 | AgentSession, VAD + семантический turn detection, barge-in, метрики; часть идей уже внедрена в live voice v2 |
| **Breezy / Hermes** | внутренний self-hosted контур | разобран (эффективность) | 2026-12-25 | 98% prompt-cache hit, append-only история, pruning tool-выводов, дешёвая auxiliary-модель; паттерны внедрены в token efficiency |
| **Goose** | https://github.com/aaif-goose/goose | **разобран** | 2026-12-25 | Эталон по context compaction, recipes/scheduling, hooks/plugins, subagent guardrails и permission modes; брать механику workflow/guardrails, не Rust-платформу целиком |
| **Aider** | https://github.com/Aider-AI/aider | **разобран** | 2026-12-25 | Эталон по repo map, cache-aware prompt chunks, architect/editor/weak ролям, edit-format reflection и benchmark-методологии; не агентная платформа |
| **Open Interpreter** | https://github.com/OpenInterpreter/open-interpreter | **разобран** | 2026-12-25 | Эталон по нативному sandbox, execpolicy, guardian reviewer, episodic memory pipeline, persistent Goals и multi-agent message board; тяжёлый Rust/Codex-форк |
| **Cline** | https://github.com/cline/cline | **разобран** | 2026-12-25 | Ближайший к Грише по TS/Node-стеку: Plan/Act, shadow checkpoints, hub + durable queue, file-based automations, connectors, plugins/hooks, teams, ACP; слабее в sandbox/памяти/governance |

> Когда конкурент разобран — статус меняется на `разобран`, карточка и adoption-строки добавляются ниже.

---

## 4. Карточка конкурента: OpenHands

### 4.1.1. Паспорт

| Поле | Значение |
|---|---|
| Репозитории | `OpenHands/OpenHands` (Agent Canvas, TypeScript/React, MIT) + `OpenHands/software-agent-sdk` (Python SDK + Agent Server + TS client, MIT) |
| Звёзды (на 2026-12-25) | ~96k у основного репозитория |
| Что это | Self-hosted developer control center для coding-агентов: OpenHands, Claude Code, Codex, Gemini CLI, Pi, OpenCode через ACP |
| Запуск | локально (host), Docker, VM, несколько Docker sandbox, Cloud/Enterprise |
| Ключевые части | Agent Canvas UI, Agent Server, Automation Server, ACP subprocesses, sandbox/runtime, event stream |

### 4.1.2. Скоринг для Гриши

| Измерение | Балл | Комментарий |
|---|---:|---|
| P1. Продуктовая близость | 2 | Coding/dev agent, а не персональный секретарь; продуктовые сценарии разные |
| P2. Каналы и UX | 3 | Сильный dev-UI (терминал, файлы, diff, браузер, метрики), но нет Telegram/PWA-голоса/комнат |
| P3. Agent loop и события | 5 | Event-sourced, seq cursor, replay/reconnect, planning socket, optimistic UI |
| P4. Контекст и память | 4 | LLM condenser, progressive disclosure skills, triggers, `MEMORY.md`; но доменная память проще нашей |
| P5. Инструменты и sandbox | 5 | Workspace/runtime abstraction, Docker/remote, lifecycle, per-conversation sandbox |
| P6. Безопасность | 4 | Детерминированные analyzers, shell semantics, confirmation policy, secrets; но auth/tenant-модель проще нашей |
| P7. Автоматизация и интеграции | 5 | Cron + webhooks + filters + signatures + run history + budgets + ACP + MCP/skills |
| P8. Зрелость и эксплуатация | 4 | Сильные тесты/доки, но тяжёлый стек (Node 24 + Python/uv + Docker) и неполное покрытие реальных ACP/OS-путей |

**Итог:** 32/40. Это эталон для заимствования инженерных паттернов, но не продуктовая замена Гриши.

### 4.1.3. Что у OpenHands лучше

1. **Event replay cursor.** `SeqCursor` переподключается с последнего непрерывного seq, дедуплицирует replay, отделяет durable-события от progress-кадров.
2. **Runtime/workspace abstraction.** `LocalWorkspace`/`RemoteWorkspace`, per-conversation runtime scope, создание/освобождение, Docker/VM/cloud, несколько sandbox'ов одновременно.
3. **Progressive-disclosure skills.** В промпт попадает только каталог skill; полный текст читается по требованию; есть keyword/task/path triggers, ресурсы `scripts/references/assets`, единый `disabled_skills` deny-list.
4. **LLM condenser.** Отдельная LLM для суммаризации, `keep_first`, hard/soft condense, обработка token/event/request-причин, hard reset с retry/scaling.
5. **Planning mode и child conversations.** Отдельный planning-контекст/сокет, план как файл, parent/child conversations, `delegate`, `task_tracker`, `max_iterations` и `max_budget_per_run`.
6. **Безопасность действий.** Детерминированные `PatternSecurityAnalyzer`/`PolicyRailSecurityAnalyzer`, shell AST/семантика, сканирование executable args отдельно от reasoning, `HIGH/UNKNOWN -> confirmation`.
7. **Automations как продукт.** Cron + webhook-события + JMESPath-фильтр + HMAC/signature scheme + run history + бюджеты + KV + шаблоны/export/import.
8. **ACP.** Внешние агенты (Claude Code/Codex/Gemini/Pi/OpenCode) как backend через JSON-RPC stdio, credentials через secret store, skills каталогом `SKILL.md`.
9. **Usage/observability.** Метрики prompt/completion/cache read/write, usage panel, max budget per task, task tracker.
10. **Verification-подход.** Testing matrix (npm/Docker × OS × agents × automations), mock-LLM e2e, Docker e2e, evidence-артефакты.

### 4.1.4. Что у OpenHands хуже или не подходит Грише

1. **Не персональный ассистент.** Нет Telegram/PWA-секретаря, комнат/пространств, голоса, финансов, напоминаний, семейных/бизнес-сценариев.
2. **Слабее multi-tenant/RBAC.** Один API-key на backend, firewall/self-host как основной контур; известный риск общего origin VSCode/Canvas и localStorage API-ключей.
3. **Тяжёлый стек и деплой.** Node 24 + Python/uv + Agent Server + Automation Server + ingress/static + Docker/VM.
4. **Host mode опасен.** Без Docker агент имеет доступ к ФС хоста; документация сама предупреждает.
5. **Файловая память `MEMORY.md`** не заменяет нашу SQLite-память с tenant/user/rooms/источниками.
6. **Высокий потенциал расхода.** 500 итераций по умолчанию, planning/subagents/condenser из отдельных LLM-вызовов без жёстких бюджетов.
7. **File-tool зависимость progressive disclosure** плохо ложится на голос и не-файловые skills.
8. **Automation — отдельный сервис/репозиторий**, не встроен в SDK.
9. **ACP без sandbox/approvals рискован** для нашего продукта.

---

## 4.2. Карточка конкурента: Goose

### 4.2.1. Паспорт

| Поле | Значение |
|---|---|
| Репозиторий | https://github.com/aaif-goose/goose (редирект со старого `block/goose`), Apache-2.0 |
| Звёзды (на 2026-12-25) | ~58k |
| Язык/стек | Rust; ядро `oi-kit` (agent state machine, context management, providers, local inference), Desktop (macOS/Linux/Windows), CLI, ACP server/client, MCP extensions |
| Что это | General-purpose локальный AI-агент для coding/research/writing/automation/data analysis + reusable Rust-платформа для встраивания агентов |
| Ключевые модули | `crates/oi-kit-agent` (state machine/operations/compaction/subagents), `crates/oi-kit-context-management`, `crates/goose` (agent/recipes/scheduler/permissions/security/gateway/live_voice), `ui/desktop`, `ui/goose-acp` |
| Особенности | ACP server (`goose acp`) и ACP-провайдеры (Claude Code/Codex/Gemini/Cursor/CLI providers), 85+ LLM-провайдеров, локальный inference, recipes, scheduling, plugins+hooks, subagents, Telegram gateway (experimental), dictation/live voice service |

### 4.2.2. Архитектура и как устроен агент

1. **Ядро - `oi-kit-agent`, а не монолитный desktop.** Агент представлен state machine: `StateMachine` получает `Conversation` и проходит шаги `Operation`/`Inference`; операции возвращают `not_applicable`, `applied` или `yielded`, сохраняют состояние и эмитят события. Это даёт воспроизводимый порядок шагов, отмену и расширяемость без переписывания цикла.
   - `crates/oi-kit-agent/src/machine.rs`, `operation.rs`, `events.rs`.
   - В pipeline есть отдельные операции: `Inference`, `ToolApprovalOperation`, `UnhandledToolCallsOperation`, `SteerOperation`, `MaxTurnsOperation`, `CompactionOperation`.
2. **Интерфейсы - отдельные оболочки над одним ядром.** Desktop (macOS/Linux/Windows), CLI и ACP-режим подключаются к `oi-kit`/`crates/goose`; desktop умеет работать с локальным или удалённым backend/ACP. UI не содержит бизнес-логику агента.
3. **Расширения - MCP + нативные tool-серверы.** MCP extensions дают tools/resources/prompts; разработчик получает файловые/terminal-инструменты, browser, task tracker, subagents, workflow. Есть `tool_visibility` (какие tools видны модели, какие только UI/app) и `tool_deferral` (схема tools загружается по требованию через `enable_tools`).
4. **Контекст и компрессия - отдельные подсистемы.** `oi-kit-context-management` считает токены, строит structured summary и fallback-суммаризацию; `compaction` работает в двух режимах: in-band (суммаризация на живом prefix) и standalone (отдельный запрос при переполнении контекста).
5. **Безопасность - послойная.** Permission modes + per-tool permissions, security inspectors (prompt injection, adversary, egress, security), OSV malware check для `npx/uvx`, git command safety, subprocess cleanup, hooks `PreToolUse`. При этом sandbox как обязательный слой отсутствует - агент работает на host/VM/container, который дал пользователь.
6. **Автоматизация - через recipes и scheduler.** Recipe описывает расширения, инструкции, параметры, модель, retry/success checks, `response.json_schema`, subrecipes и ограничения tools; scheduler запускает recipe по cron, умеет pause/unpause/update/run-now и хранит snapshot рецепта.
7. **Внешние агенты - ACP и subagents.** Внешние CLI-агенты подключаются как providers; собственные subagents - изолированные инстансы goose с ограничениями по turns/timeout/extensions. ACP работает и как server, и как client; roaming ACP использует P2P-транспорт и public-key cards.

### 4.2.3. Скоринг для Гриши

| Измерение | Балл | Комментарий |
|---|---:|---|
| P1. Продуктовая близость | 3 | Ближе OpenHands к «общему агенту» (research/writing/automation), но всё ещё desktop/CLI developer-first; нет комнат/финансов/PWA-секретаря |
| P2. Каналы и UX | 4 | Desktop + CLI + ACP + Telegram (experimental) + voice dictation/live voice; мобильный доступ через туннель удалён |
| P3. Agent loop и события | 4 | `oi-kit` state machine: operations → inference, cancel, steer, max turns, tool approval, unhandled tool calls; устойчивый persisted state |
| P4. Контекст и память | 5 | Proactive auto-compaction, in-band + standalone, structured summary с lossless fallback, tool-output summarization, MOIM persistent instructions, hierarchical hints, skills |
| P5. Инструменты и sandbox | 3 | Сильный MCP/plugin ecosystem, tool deferral, visibility, OSV malware check; первого класса sandbox нет — host/VM/Docker на пользователе |
| P6. Безопасность | 4 | Permission modes + per-tool Allow/Ask/Never, CLI-provider approval bridge, prompt injection/command/egress/adversary inspectors, OSV, git security, subprocess cleanup; default autonomous и сканеры opt-in |
| P7. Автоматизация и интеграции | 4 | Recipes (parameters/response schema/retry/checks/subrecipes), cron scheduler, hooks, plugins, ACP/MCP; webhook event triggers слабее OpenHands |
| P8. Зрелость и эксплуатация | 4 | Большой CI, provider/toolcall/MCP conformance, ACP tests, evals/harbor, кроссплатформенность; `oi-kit` alpha, тяжёлый Rust-стек, часть функций experimental |

**Итог:** 31/40. Очень сильный источник паттернов для workflow/guardrails/compaction, но не замена Грише.

### 4.2.4. Что у Goose лучше - подробно

1. **Context compaction глубже нашего.** Proactive auto-compaction по `reported_context_tokens + unreported tool tokens`, default порог 80% / 225k, in-band и standalone (восстановление после `ContextLengthExceeded`), structured summary schema (`user_intent`, `files`, `errors_and_fixes`, `pending_tasks`, `current_work`, `next_step`), lenient parse и lossless fallback на raw text, поэтапное удаление tool responses middle-out, background summarization старых tool-выводов.
2. **Persistent instructions (MOIM).** Отдельный слой критичных правил, который перечитывается и вставляется в рабочий контекст каждый turn, с лимитом 64KB; не «забывается» при росте истории. Требует осторожности с prompt-cache.
3. **Hierarchical context hints.** `AGENTS.md`/`.goosehints` загружаются на старте, а вложенные файлы папок — при первом обращении к файлу в этой папке; есть `@file` включение и локальный приоритет над глобальным.
4. **Tool deferral и visibility.** `GOOSE_TOOL_DEFERRAL=lookup` + `enable_tools` загружает MCP-схемы по требованию; `_meta.ui.visibility` разделяет model-only и app-only tools; `GOOSE_TOOL_DEFERRAL_ALWAYS_LOAD` оставляет нужные схемы eager. Прямое продолжение нашей работы по token efficiency.
5. **Recipes.** YAML/JSON-сценарий с typed parameters, `activities`, `extensions` и `available_tools`, `settings`/`max_turns`, `response.json_schema`, `retry` с shell-checks и `on_failure`, `sub_recipes`, версией, валидацией и security warnings.
6. **Scheduler + recipe snapshots.** Cron-расписание, pause/unpause, update, run-now, список сессий по расписанию; при добавлении расписания рецепт копируется в отдельное хранилище, чтобы изменения файла не ломали запуск.
7. **Subagents с явными guardrails.** Изолированные инстансы, последовательные/параллельные, max concurrency (default 5), per-subagent max turns/timeouts, ограничение extensions/tools, запрет вложенного spawn и изменения расписаний, live-видимость tool calls, краткий итог родителю, отдельные model/provider на subagent.
8. **Hooks (Open Plugins).** `SessionStart/End`, `Stop`, `UserPromptSubmit`, `PreToolUse/Result`, `PostToolUse/Failure`, `BeforeReadFile`, `AfterFileEdit`, `BeforeShellExecution`, `AfterShellExecution`; regex matcher, timeout, `PreToolUse` может block/allow, стабильный `tool_call_id`, `policy_evaluated`, `blocked_by`.
9. **Plugins как упаковка.** Plugin manifest = skills + hooks + scripts; установка из git, update, auto-update (с rate-limit), disable-list, namespaced skills `plugin:skill`.
10. **Permission model.** Три режима (`auto`, `manual/approve`, `smart_approve`) + per-tool `Always Allow / Ask Before / Never Allow`; единый permission bridge для Claude Code/Codex/Gemini CLI providers; рекомендация держать <25 tools.
11. **Security inspectors.** Prompt injection scanner (patterns + optional ML/command classifier), `adversary_inspector`, `egress_inspector` (data exfiltration), `security_inspector`, OSV MAAL check для `npx`/`uvx`, git command security, subprocess cleanup, проверка precedence tool permissions.
12. **Agent state machine (`oi-kit`).** Operations с контрактом `not_applicable/applied/yielded`, persisted conversation, cancel, steer queue, `MaxTurnsOperation` с `turn-budget` в MOIM, `ToolApprovalOperation`, `UnhandledToolCallsOperation`; core переиспользуем как библиотеку/WASM.
13. **Custom agents и чёткая таксономия.** Agent = роль/тон/модель; Skill = процедура/знания; Recipe = повторяемый workflow с параметрами; Subagent = изолированная делегация. Это хорошо ложится на UX комнат/ролей/автоматизаций.
14. **ACP в обе стороны + Roaming.** `goose acp` как ACP server, ACP-агенты как providers/subagents, external Codex как MCP subagent; экспериментальный Roaming ACP over iroh QUIC с mutual public-key cards, fingerprint acceptance и QR-пейрингом.
15. **Наблюдаемость и conformance.** OTel-поля `gen_ai.usage.*`, cache read/write tokens, cache TTL, model toolcall conformance CI, MCP conformance, ACP tests, local inference perf tests.

### 4.2.4.1. Подтверждение по исходникам

- State machine и операции: [`crates/oi-kit-agent/src/machine.rs`](https://github.com/aaif-goose/goose/blob/main/crates/oi-kit-agent/src/machine.rs), [`operation.rs`](https://github.com/aaif-goose/goose/blob/main/crates/oi-kit-agent/src/operation.rs), [`steer.rs`](https://github.com/aaif-goose/goose/blob/main/crates/oi-kit-agent/src/steer.rs), [`max_turns.rs`](https://github.com/aaif-goose/goose/blob/main/crates/oi-kit-agent/src/max_turns.rs).
- Context/compaction: [`crates/oi-kit-agent/src/compaction/mod.rs`](https://github.com/aaif-goose/goose/blob/main/crates/oi-kit-agent/src/compaction/mod.rs), [`crates/oi-kit-context-management/src/structured.rs`](https://github.com/aaif-goose/goose/blob/main/crates/oi-kit-context-management/src/structured.rs), [`summarize.rs`](https://github.com/aaif-goose/goose/blob/main/crates/oi-kit-context-management/src/summarize.rs).
- Permissions/security/subagents/tools: [`docs/guides/managing-tools/goose-permissions.md`](https://goose-docs.ai/docs/guides/managing-tools/goose-permissions), [`docs/guides/managing-tools/tool-permissions.md`](https://goose-docs.ai/docs/guides/managing-tools/tool-permissions), [`docs/guides/context-engineering/subagents.mdx`](https://goose-docs.ai/docs/guides/context-engineering/subagents), [`crates/oi-kit-agent/src/mcp/malware_check.rs`](https://github.com/aaif-goose/goose/blob/main/crates/oi-kit-agent/src/mcp/malware_check.rs), [`tool_visibility.rs`](https://github.com/aaif-goose/goose/blob/main/crates/oi-kit-agent/src/tool_visibility.rs).
- Skills/hooks/plugins/recipes: [`using-skills.md`](https://goose-docs.ai/docs/guides/context-engineering/using-skills), [`hooks.md`](https://goose-docs.ai/docs/guides/context-engineering/hooks), [`plugins.md`](https://goose-docs.ai/docs/guides/context-engineering/plugins), [`docs/guides/recipes/*`](https://goose-docs.ai/docs/guides/recipes), [`crates/goose/src/recipe`](https://github.com/aaif-goose/goose/tree/main/crates/goose/src/recipe), [`crates/goose/src/scheduler`](https://github.com/aaif-goose/goose/tree/main/crates/goose/src/scheduler).
- ACP/roaming/custom agents/gateway: [`docs/guides/roaming-agents.md`](https://goose-docs.ai/docs/guides/roaming-agents), [`docs/guides/context-engineering/custom-agents.md`](https://goose-docs.ai/docs/guides/context-engineering/custom-agents), [`docs/experimental/remote-access/telegram-gateway.md`](https://goose-docs.ai/docs/experimental/remote-access/telegram-gateway), [`crates/goose/src/acp`](https://github.com/aaif-goose/goose/tree/main/crates/goose/src/acp), [`crates/goose/src/gateway`](https://github.com/aaif-goose/goose/tree/main/crates/goose/src/gateway).
- Проверка вывода: репозиторий клонирован на `2026-12-25`, просмотрены docs и исходники; тесты/код Goose не запускались (это анализ, не интеграция).

### 4.2.5. Что у Goose хуже или не подходит Грише

1. **Desktop/CLI developer-first.** Нет PWA/Telegram-секретаря уровня Гриши, комнат/пространств, финансов, семейных сценариев; Telegram gateway experimental, mobile tunnel удалён.
2. **Тяжёлый Rust-стек.** Репозиторий ~600+ MB, долгая сборка, `oi-kit` alpha; для VPS-секретаря на Node/TS/SQLite это лишний вес.
3. **Default autonomous mode.** `Autonomous Mode` включён по умолчанию; security scanners выключены/opt-in; hooks/plugins/MCP выполняют код на хосте; документация сама предупреждает про prompt injection и недоверенные плагины.
4. **Нет первого класса sandbox.** Полагается на VM/container снаружи; изоляция периметра (как у OpenHands) не встроена.
5. **Слабее multi-tenant/RBAC/audit.** Файловая конфигурация `~/.config/goose`, single-user sessions; нет наших tenant/room/roles/approval-binding/audit chain.
6. **Нет жёсткого USD-бюджета на run.** `max_turns` ограничивает число шагов, но не деньги/токены; в документации это прямо оговорено.
7. **Слабее event-driven automations.** Cron scheduling/recipes есть, но webhook-события с signature/filter/run budget, как у OpenHands, не являются первым классом.
8. **Persistent instructions и hints — токен-компромисс.** MOIM каждый turn и 64KB cap могут бить по prompt cache и стоимости; подходит для критичных guardrails, не для всего контента.
9. **Память проще нашей.** `.goosehints`, skills, memory MCP extension; нет SQLite-фактов/rooms/user model с source/importance/tenant.
10. **Skills/плагины без нашей trust-модели.** Нет нашей системы trust tier/подписи/approval импорта; plugin auto-update повышает supply-chain риск.
11. **Сложность UX.** Recipes/plugins/hooks/ACP/CLI providers — мощно, но порог входа для обычного пользователя выше, чем у Гриши.
12. **Часть возможностей experimental/feature-gated.** Roaming/Telegram/live voice, `scheduler`/`roaming` feature flags, `oi-kit` alpha; не всё production-ready.

---

### 4.2.6. Сравнение Goose с Гришей по слоям

| Слой | Goose | Гриша | Вывод |
|---|---|---|---|
| Основной продукт | Desktop/CLI general agent | PWA + Telegram + комнаты + голос | Гриша продуктово ближе владельцу |
| State machine | `oi-kit` operations/inference | turn worker + orchestration | Goose чище контрактами операций |
| Context | proactive structured compaction | `context-policy` + stable cache + компрессия | Goose глубже в compaction; Гриша лучше в доменной памяти |
| Skills | SKILL.md, plugins/hooks, progressive | trust tiers, packs, room/space policy, import | Гриша сильнее по trust/продукту, Goose по механике |
| Tools | MCP + deferral + visibility + OSV | tool catalog + MCP + CLI-tools + host tools | Goose сильнее в tool lifecycle/безопасности установки |
| Permissions | auto/manual/smart + per-tool | capabilities/approvals/audit/tenant | Гриша сильнее по multi-tenant/аудиту; Goose по UX риск-режимов |
| Automations | recipes + cron + hooks | workflows + reminders + cron | Goose сильнее в переносимых recipes/валидации, Гриша в каналах |
| Subagents | встроены + guardrails | делегирование/child conversations | Goose даёт готовые ограничения |
| Deploy | Rust/desktop/CLI | Node/TS/SQLite single VPS | Гриша легче и дешевле в эксплуатации |

---

## 4.3. Карточка конкурента: Aider

### 4.3.1. Паспорт

| Поле | Значение |
|---|---|
| Репозиторий | https://github.com/Aider-AI/aider, Apache-2.0 |
| Звёзды (на 2026-12-25) | ~50.6k, ~5.2k forks, ~6.8M установок PyPI |
| Язык/стек | Python CLI/TUI, LiteLLM (почти любой LLM-провайдер), tree-sitter, networkx, GitPython, optional Streamlit GUI, optional Playwright scraper |
| Что это | AI pair programming в терминале: редактирование кода в существующем git-репозитории с LLM, а не общая агентная платформа |
| Ключевые модули | `aider/coders/*` (`Coder`, `ChatChunks`, `ArchitectCoder`, edit formats), `aider/repomap.py`, `aider/history.py`, `aider/linter.py`, `aider/repo.py`, `aider/commands.py`, `aider/watch.py`, `aider/voice.py`, `aider/gui.py`, `benchmark/*` |
| Особенности | Repo map, git auto-commits/undo, lint/test feedback, architect/editor/weak model split, prompt caching, watch-режим по AI-комментариям, голос, изображения/URL, leaderboard/benchmark |
| Ограничения лицензии/эксплуатации | Apache-2.0; Python-рантайм; single-user CLI; benchmark требует Docker, но обычная работа Aider идёт на host без sandbox |

### 4.3.2. Архитектура и как устроен агент

1. **Coder как центральный объект.** `aider/coders/base_coder.py` управляет сессией: загружает файлы в чат и read-only файлы, строит prompt, вызывает LLM, парсит ответ в edit-формате, применяет изменения, запускает git/lint/test, ведёт историю, токены и стоимость.
2. **Edit formats вместо универсальных tool-вызовов.** У модели нет общего `run_tool`; она отвечает в одном из форматов (`diff`, `diff-fenced`, `editblock`, `udiff`, `whole`, `patch`, `func`, `editor-diff`, `editor-whole` и др.). Coder парсит ответ, ищет совпадения в файлах, применяет патч, а при malformed/failed edit просит модель исправить (`reflected_message`, до `max_reflections=3`). `search_replace.py` делает гибкий поиск места замены.
3. **Архитектор / редактор / слабая модель.** `ArchitectCoder` сначала получает план от основной/сильной модели, затем передаёт его `editor_model` с editor-edit-format для применения; `weak_model` используется для commit messages и суммаризации истории. Это разделение качества и стоимости, а не один LLM на все операции.
4. **Repo map.** `RepoMap` строит граф файлов/идентификаторов из tree-sitter tags, ранжирует его PageRank с персонализацией по файлам в чате, упомянутым идентификаторам и компонентам путей и укладывает в бюджет `map_tokens`; теги кэшируются в `.aider.tags.cache.vN` (diskcache/SQLite), refresh-режимы: `auto/always/files/manual`.
5. **Prompt chunks и кэш.** `ChatChunks` фиксирует порядок: `system` → `examples` → `readonly_files` → `repo` → `done` → `chat_files` → `cur` → `reminder`. `cache_control` ставится на examples/system, repo/read-only и chat_files; `--cache-prompts` включает режим, `--cache-keepalive-pings` periodically прогревает кэш.
6. **История.** `ChatSummary` суммаризирует историю, когда она превышает `max_chat_history_tokens`: выделяет head/tail, рекурсивно сжимает head, сохраняет свежий хвост и пишет summary как user-message. Это рабочая, но простая стратегия: без structured schema, lossless fallback и tool pruning.
7. **Git и проверка.** `GitRepo`/`base_coder` умеют auto-commit с осмысленным сообщением, `aider_commit_hashes`, `/undo`, `/diff`, `/git`, `--no-auto-commits`, `--dry-run`; после правок запускается линтер (`auto_lint`) и опционально test command (`auto_test`), а ошибки возвращаются модели как `reflected_message` для исправления.
8. **Интерфейсы.** CLI/TUI, опциональный Streamlit GUI (`gui.py`), watch-режим (`FileWatcher` по изменениям файлов и AI-комментариям `AI!`/`AI?`), IDE через watch/comments, `/voice` (Whisper/OpenAI), `/web` (Playwright-скрейп URL в markdown), копипаст в веб-чат.
9. **Модели и метаданные.** `ModelSettings`/`Model` описывают `edit_format`, `weak_model_name`, `editor_model_name`, `cache_control`, `reminder`, лимиты контекста, цены и cache-hit цены; поддерживаются `.aider.model.settings.yml`, `.aider.model.metadata.json`, aliases, reasoning effort/thinking tokens.
10. **Benchmark как отдельный контур.** `benchmark/` запускает Exercism polyglot и SWE-bench в Docker, измеряет `pass_rate_1/2`, `percent_cases_well_formed`, malformed/syntax/indentation errors, context exhaustion, стоимость и время; leaderboard data лежит в `aider/website/_data`.

### 4.3.3. Скоринг для Гриши

| Измерение | Балл | Развёрнутое обоснование |
|---|---:|---|
| P1. Продуктовая близость | 2 | Aider - pair programmer для кода в терминале, не персональный/бизнес-секретарь. По продукту далёк от Гриши, но его edit-механика полезна для code/host-задач |
| P2. Каналы и UX | 2 | CLI/TUI, optional Streamlit GUI, watch/IDE comments, voice/image/URL; нет PWA, Telegram, комнат, mobile, multi-user |
| P3. Agent loop и события | 3 | Есть осмысленный цикл: prompt → edit → apply → lint/test → reflection; architect/editor handoff; но нет tool-calling loop/MCP, durable event-sourcing, replay, subagents, planning как отдельного состояния |
| P4. Контекст и память | 4 | Очень сильный для кода: repo map (tree-sitter + PageRank + token budget + cache), cache-aware chunk order, read-only files, summarization. Но нет skills/triggers/hooks, structured compaction, долговременной памяти/tenant-модели |
| P5. Инструменты и sandbox | 2 | Богатые edit-форматы и git/lint/test, но нет универсальных tools/MCP/browser orchestration; sandbox нет (Docker используется только в benchmark) |
| P6. Безопасность | 1 | Нет approvals/security analyzers/audit/tenant; есть read-only файлы, `.aiderignore`, git, но нет изоляции исполнения и проверки рисков |
| P7. Автоматизация и интеграции | 1 | Нет scheduler/recipes/webhook/automation/plugins/MCP/ACP; есть только watch, команды и benchmark/leaderboard |
| P8. Зрелость и эксплуатация | 4 | Зрелый CLI, 50k звёзд, 6.8M установок, Apache-2.0, большие языковые тесты/бенчмарки, кроссплатформенные workflow; но много открытых issue (2k+), Python-стек, single-user |

**Итог:** 19/40. Aider - не платформа для Гриши, но лучший из трёх источник паттернов для **редактирования кода, repo map, architect/editor-ролей, git/lint feedback и benchmark-методологии**.

### 4.3.4. Что у Aider лучше - подробно

#### A. Repo map: дешёвый контекст по кодовой базе
- `RepoMap` индексирует tree-sitter tags (файл, строка, имя, kind), строит граф ссылок/упоминаний и ранжирует PageRank с персонализацией: файлы в чате, упомянутые имена файлов и идентификаторов, компоненты путей получают больший вес. Это algorithmic retrieval без embeddings.
- `map_tokens` и `map_mul_no_files` регулируют бюджет карты; без файлов в чате карта получает больше места; `/map`, `/map-refresh`, `--map-refresh` управляют актуальностью.
- Теги кэшируются в `.aider.tags.cache.vN`, большие репозитории не парсятся заново каждый turn; token_count для больших текстов использует сэмплирование строк.
- **Почему Грише:** для рабочих/code-задач и host-инструментов это дешёвый способ дать модели «карту проекта» без отправки всех файлов. В наших skills/CLI/workspace-сценариях можно добавить `workspace map` по файлам/символам, а не только FTS5 по документам. Для обычных комнат/финансов это не нужно.

#### B. Cache-aware prompt chunks и прогрев кэша
- `ChatChunks` фиксирует стабильный порядок и ставит `cache_control` на examples/system, repo/read-only и chat_files; `--cache-prompts` включает режим, `--cache-keepalive-pings` шлёт периодические пинги на 5-минутном интервале, чтобы не дать кэшу остыть.
- Aider считает `prompt_cache_hit_tokens`/`cache_read_input_tokens` и `cache_creation_input_tokens`, учитывает стоимость cache-hit (Anthropic: 1.25x за write, 0.10x за hit); при streaming+caching предупреждает, что оценка стоимости может быть неточной.
- **Почему Грише:** мы уже внедрили stable prefix/volatile tail и cache-метрики, но у нас нет явного provider cache policy (breakpoint/keepalive/write-vs-hit cost formula) как отдельного слоя. Aider подтверждает правильность нашего направления и даёт готовую модель учёта.

#### C. Architect / editor / weak model roles
- `--architect` включает двухфазный режим: strong/architect model пишет план и инструкции, не редактируя; `--editor-model` применяет изменения своим edit-форматом; `--auto-accept-architect` управляет подтверждением. `weak_model` генерирует commit messages и суммаризирует историю.
- В `ArchitectCoder.reply_completed()` редактор создаётся с `editor_model`, `editor_edit_format`, `map_tokens=0`, `cache_prompts=false`, пустой историей `cur/done`; так редактор получает только план архитектора и не тащит лишний контекст.
- **Почему Грише:** у нас есть fast/main/vision routing, но нет явной роли «архитектор» (план/рассуждение) и «редактор» (дешёвое применение) с разными моделями и контекстами. Это одновременно повышает качество сложных задач и снижает стоимость: дорогая модель думает, дешёвая применяет.

#### D. Edit formats, reflection и lint/test feedback
- Aider поддерживает много форматов (`diff`, `diff-fenced`, `editblock`, `udiff`, `whole`, `patch`, `func`, editor-варианты), выбирает формат по модели, а при malformed/failed edit просит модель исправить (`reflected_message`, до `max_reflections=3`). `search_replace.py` умеет гибко искать место замены.
- После правок `auto_lint` запускает линтер (встроенный Python/flake8 или пользовательские команды), а `auto_test` — тестовую команду; ошибки возвращаются модели как контекст для исправления, с tree-context вокруг строк ошибок.
- **Почему Грише:** наши workspace/host-задачи используют file_editor/apply_patch/CLI, но нет единого per-model edit-format fallback и автоматического loop «правка → lint/test → исправление ошибок». Это можно добавить для code-related workflows/rooms, не меняя основной текстовый чат.

#### E. Git checkpoints и безопасный откат
- Aider автоматически коммитит изменения (с `--no-auto-commits` и `--dry-run` для отключения), ведёт `aider_commit_hashes`, поддерживает `/undo` последнего aider-коммита, `/diff` и `/git`; коммиты помечаются авторством/co-authored-by по флагам.
- **Почему Грише:** для любых изменений файлов/кода через агента нужен явный checkpoint перед/после действия и понятный откат. Это хорошо стыкуется с OH-07/GS-03 и защищает от «агент сломал рабочее дерево».

#### F. Read-only vs editable context
- `/add` добавляет файл в редактируемый чат, `/read-only` добавляет файл только для просмотра или переводит все файлы чата в read-only, `/drop` убирает файл из контекста; `.aiderignore` исключает лишние файлы из repo map.
- **Почему Грише:** аналогично можно явно разделять `read-only context` (правила комнаты, справочники, документы) и `writable workspace` (файлы, которые разрешено менять) для проектных/хост-сценариев; это снижает риск случайных изменений.

#### G. Watch/IDE/voice/URL как UX-паттерны
- `--watch-files`/`FileWatcher` запускает агента по AI-комментариям в изменённых файлах (`AI!` — изменить, `AI?` — спросить), что даёт «агент в цикле разработки» без отдельного UI.
- `/voice` записывает и транскрибирует голос (Whisper/OpenAI), `/web` скрейпит URL в markdown через Playwright, поддерживаются изображения; `/copy`, `/paste` работают с web-чатами.
- **Почему Грише:** это не приоритет для ядра, но паттерн «триггер из файла/события» полезен для будущего watch-режима рабочих сессий; voice/images у нас уже сильнее.

#### H. Benchmark-методология и лидерборд
- Aider benchmark запускает Exercism polyglot и SWE-bench в Docker, измеряет `pass_rate_1`, `pass_rate_2`, `percent_cases_well_formed`, malformed/syntax/indentation errors, context exhaustion, cost, seconds per case, git commit hash и версию; результаты публикуются в leaderboard data.
- Docker для benchmark - осознанная мера безопасности: harness исполняет сгенерированный моделью код без ручного ревью.
- **Почему Грише:** это готовый шаблон для нашего `eval:live`: фиксировать commit SHA, модель, edit/agent-формат, стоимость, well-formedness и ошибки, а не только pass/fail бизнес-тестов. Docker-изоляция benchmark особенно важна, если агент генерирует исполняемый код.

#### I. Модельные настройки и metadata
- `ModelSettings`/`Model` хранят `edit_format`, weak/editor models, `cache_control`, `reminder`, лимиты контекста, цены и cache-hit цены; `.aider.model.settings.yml` и `.aider.model.metadata.json` позволяют описывать неизвестные модели.
- `max_chat_history_tokens` по умолчанию вычисляется как 1/16 контекста модели (в диапазоне 1024..8192), `reminder` может быть `sys` или `user` - куда вставлять system reminder.
- **Почему Грише:** можно расширить наш каталог моделей полями `edit_format`, `cache_policy`, `architect/editor/weak` ролями и per-model ограничениями, чтобы routing был предсказуемым.

### 4.3.5. Что у Aider хуже или не подходит Грише - подробно

1. **Нет агентной платформы.** Aider не умеет вызывать произвольные tools/MCP, строить многошаговые tool loops, запускать subagents, планировать через отдельный planning-поток или хранить event-sourced состояние. Это редактор кода с LLM-ответом, а не runtime для персонального агента.
2. **Нет sandbox/approvals/audit.** Исполнение и правки идут на host; approvals как системы нет, security analyzers нет, audit chain нет. Docker используется только в benchmark, не в обычной работе.
3. **Нет multi-tenant/RBAC/rooms.** Один пользователь, локальные файлы/конфиг; нет tenant/user/space/room, ролей, приглашений, audit.
4. **Нет каналов Гриши.** Нет PWA/offline, Telegram, комнат, голосового live-диалога уровня Гриши (есть только запись/Whisper), финансов, задач, напоминаний, семейных сценариев.
5. **Нет автоматизаций и планировщика.** Нет cron/recipes/webhooks/hooks/plugins/ACP; watch-режим - не автоматизация.
6. **Контекст только для кода/чата.** Repo map сильный, но нет долговременной памяти, skills-каталога с trust/triggers, structured compaction, tool pruning, hooks.
7. **Суммаризация истории простая.** `ChatSummary` режет/сжимает head/tail и пишет текстовое summary; нет structured schema, lossless fallback, event-границ, сохранения критичных tool-фактов. Для длинных рабочих сессий это слабее Goose/OpenHands.
8. **Зависимость от Python/CLI.** Для нашего Node/TS-монолита переносить Python-код нельзя; брать нужно алгоритмы/контракты, а не runtime.
9. **Риск auto-commit/автолинта.** По умолчанию auto-commits и auto-lint могут менять git-историю и запускать команды; для Гриши нужны явные approvals/rollback и запрет на неожиданные команды.
10. **Нет встроенного бюджета/стоимости как лимита.** Есть учёт токенов/стоимости и лимиты контекста, но нет hard USD budget per run.

### 4.3.6. Сравнение Aider с Гришей по слоям

| Слой | Aider | Гриша | Вывод |
|---|---|---|---|
| Продукт | CLI pair programmer | PWA/Telegram/комнаты/голос | Гриша несопоставимо шире |
| Контекст кода | Repo map + cache-aware chunks | FTS5 knowledge + skills + memory | Aider лучше для кода, Гриша для доменных данных |
| Модели | architect/editor/weak + edit formats | fast/main/vision + tool packs | Aider даёт готовую ролевую схему для code-задач |
| Проверка | lint/test reflection, auto-commit | approvals, workflows, evals | Aider сильнее в edit feedback; Гриша в governance |
| Безопасность | read-only/.aiderignore, нет sandbox | capabilities/approvals/audit/rooms | Гриша сильно сильнее |
| Автоматизация | watch/CLI | workflows/reminders/cron | Гриша сильнее |
| Бенчмарки | Docker polyglot/SWE-bench leaderboard | mock/API/e2e evals | Aider даёт образец live-benchmark |

### 4.3.7. Подтверждение по исходникам

- Repo map: [`aider/repomap.py`](https://github.com/Aider-AI/aider/blob/main/aider/repomap.py) - `get_ranked_tags`, `nx.pagerank`, `TAGS_CACHE_DIR`, `map_mul_no_files`, token sampling.
- Prompt chunks/cache: [`aider/coders/chat_chunks.py`](https://github.com/Aider-AI/aider/blob/main/aider/coders/chat_chunks.py), [`aider/coders/base_coder.py`](https://github.com/Aider-AI/aider/blob/main/aider/coders/base_coder.py) - `format_chat_chunks`, `add_cache_control_headers`, `warm_cache`, cache hit/write cost.
- Architect/editor: [`aider/coders/architect_coder.py`](https://github.com/Aider-AI/aider/blob/main/aider/coders/architect_coder.py), [`architect_prompts.py`](https://github.com/Aider-AI/aider/blob/main/aider/coders/architect_prompts.py).
- Edit/reflection/lint/test: [`aider/coders/search_replace.py`](https://github.com/Aider-AI/aider/blob/main/aider/coders/search_replace.py), [`aider/linter.py`](https://github.com/Aider-AI/aider/blob/main/aider/linter.py), [`aider/coders/base_coder.py`](https://github.com/Aider-AI/aider/blob/main/aider/coders/base_coder.py) (`max_reflections`, `lint_edited`, `reflected_message`).
- Git/commands/watch/gui/voice: [`aider/repo.py`](https://github.com/Aider-AI/aider/blob/main/aider/repo.py), [`aider/commands.py`](https://github.com/Aider-AI/aider/blob/main/aider/commands.py), [`aider/watch.py`](https://github.com/Aider-AI/aider/blob/main/aider/watch.py), [`aider/gui.py`](https://github.com/Aider-AI/aider/blob/main/aider/gui.py), [`aider/voice.py`](https://github.com/Aider-AI/aider/blob/main/aider/voice.py).
- Benchmark: [`benchmark/README.md`](https://github.com/Aider-AI/aider/blob/main/benchmark/README.md), `benchmark/benchmark.py`, `aider/website/_data`.
- Проверка вывода: репозиторий клонирован на `2026-12-25`, просмотрены docs и исходники; тесты/код Aider не запускались.

### 4.3.8. Что берём у Aider

В backlog добавляются пункты `AI-01`-`AI-10` (см. ниже): repo map для рабочего пространства, provider cache policy/keepalive, architect/editor/weak роли, edit-format fallback + lint/test reflection, git checkpoints, read-only/writable context, benchmark-подход, model metadata/aliases, watch-triggered рабочие сессии и `/web`-контекст/URL-контекст по ссылкам. Всё остальное (CLI/Python runtime, auto-commit без approval, отсутствие sandbox) не переносим.

---

## 4.4. Карточка конкурента: Open Interpreter

### 4.4.1. Паспорт

| Поле | Значение |
|---|---|
| Репозиторий | https://github.com/OpenInterpreter/open-interpreter, Apache-2.0 |
| Звёзды (на 2026-12-25) | ~69.1k, ~5.9k forks, issues ~39 |
| Язык/стек | Rust (форк OpenAI Codex, 131 crate в `codex-rs`), Bazel/Cargo, TypeScript SDK/CLI-пакеты, Python SDK; TUI, ACP, app-server, remote exec |
| Что это | Современный терминальный coding-агент, оптимизированный под дешёвые модели (Kimi, DeepSeek, GLM), с фокусом на переносимость и эмуляцию harness'ов других агентов |
| Ключевые части | `codex-rs/core`, `codex-rs/sandboxing`, `execpolicy`, `hooks`, `skills`, `memories`, `ext/goal`, `core/src/guardian`, `agent-roles`, `agent-graph-store`, `message-board`, `realtime-webrtc`, `app-server`, `exec-server`, `chat-wire-compat`, `plugin*` |
| Историческая важность | Оригинальный Python Open Interpreter остался как community-форк `endolith/open-interpreter`; основной репозиторий теперь Rust/Codex-форк |
| Особенности | Нативный sandbox macOS/Linux/Windows, execpolicy на Starlark, hooks 14 стадий, memories pipeline, persistent Goals, Guardian reviewer, multi-agent roles/message board, ACP, Codex SDK compatibility, realtime WebRTC voice, harness switching |

### 4.4.2. Архитектура и как устроен агент

1. **База - Codex, но с крупным форком.** `FORK_DELTA.md` перечисляет сотни изменённых/добавленных путей относительно upstream Codex: provider wire compatibility, Goals, memory pipeline, native sandbox, multi-agent, Guardian, UI/CLI, remote exec, branding. Это даёт зрелое ядро Codex, но создаёт постоянную стоимость синхронизации с upstream.
2. **Ядро - Rust workspace из 131 crate.** `core` содержит сессии/треды/ходы/контекст/инструменты/события; `app-server` и `app-server-protocol` дают API/daemon/remote transport с генерируемыми схемами; `tui` - интерактивный клиент; `exec`/`exec-server` - удалённое исполнение и sandboxed FS; `plugin-*` - плагины и маркетплейсы; `ext/*` - расширения (goal, guardian, mcp, skills, memories, connectors, web-search, image-generation и др.).
3. **Модель работы - thread → turn → events.** Сессия (thread) хранит историю и состояние; turn запускает модель/tools/hooks/compaction; app-server отдаёт события клиентам, поддерживает подписку, восстановление thread, elicitation (запрос подтверждения/вопроса) и remote execution environments.
4. **Модели/провайдеры - catalog + wire adapters.** `model-provider`, `model-provider-info`, `provider-catalog`, `chat-wire-compat` поддерживают разные wire-протоколы и провайдерские расширения (например, `prompt_cache_key` у Kimi, `reasoning_content` у DeepSeek, thinking-флаги), не ломая строгие API. README заявляет переключение `/harness` (native, claude-code, claude-code-bare, zcode, kimi-code, kimi-cli, qwen-code, deepseek-tui, swe-agent, minimal); в исходниковом срезе явно видны провайдерские адаптеры и external-agent migration, но полный набор runtime-профилей harness не бросается в глаза и требует отдельной проверки версии.
5. **Безопасность - главный дифференциатор.** Нативный sandbox на macOS (Seatbelt SBPL), Linux (bubblewrap/PID namespace/policy transforms/network proxy), Windows (Windows Sandbox/MXC/restricted token), плюс sandbox integrity, violation detection, process hardening, network policy. `execpolicy` описывает правила команд на Starlark (`prefix_rule`), `guardian` - автоматический review approval-запросов.
6. **Память - отдельный двухфазный pipeline.** `memories/` содержит read/write библиотеки; Phase 1 извлекает структурированную память из rollouts, Phase 2 консолидирует её отдельным агентом в файловый git-baseline workspace (`MEMORY.md`, `raw_memories.md`, `rollout_summaries/`, skills) с citation/usage telemetry.
7. **Multi-agent - не просто subagents.** Есть `agent-roles` (TOML-роли с developer_instructions/config), `agent-graph-store` (граф связей/статусов spawn), `message-board` (локальный/remote/MCP-совместимый board с каналами, тредами, подписками, правами), capacity/residency/eviction и пересечение permission profiles для дочерних агентов.
8. **Автоматизация - Goals и remote exec, а не классический cron-продукт.** `/goal` создаёт персистентный документ цели с ревизиями, token budget, учётом прогресса, circuit breaker при отсутствии прогресса и native wakes; app-server/exec-server дают удалённое исполнение и фоновые среды, но webhook/cron-автоматизаций как у OpenHands/Cline здесь нет.

### 4.4.3. Скоринг для Гриши

| Измерение | Балл | Развёрнутое обоснование |
|---|---:|---|
| P1. Продуктовая близость | 2 | Это терминальный coding-агент для дешёвых моделей, а не персональный секретарь. Его harness/profile-подход и sandbox полезны, но комнат/финансов/PWA/Telegram-продукта нет |
| P2. Каналы и UX | 2 | TUI/CLI, ACP, Codex exec/SDK, app-server/daemon, local web chat/workstation, remote exec; нет PWA, Telegram, комнат, мобильного assistant-интерфейса |
| P3. Agent loop и события | 5 | Thread/turn/event протокол, app-server/daemon/remote transport, generated schemas, elicitation, thread resume/recovery, Goals, multi-agent graph/message board; очень зрелая событийная архитектура |
| P4. Контекст и память | 5 | Двухфазный memory pipeline с citations/usage/redaction, compaction remote v2, AGENTS.md, portable skills, plugins, Goal document; почти эталон для долгоживущего агента |
| P5. Инструменты и sandbox | 5 | Лучший sandbox среди четырёх: Seatbelt, bwrap, Windows Sandbox/MXC, network proxy, execpolicy, sandboxed FS, remote exec, MCP/plugins/connectors |
| P6. Безопасность | 4 | Execpolicy, guardian reviewer, permissions intersection, hooks, sandbox integrity, secret redaction, plugin verification; но нет нашей multi-tenant RBAC/audit-chain/room-модели, а sandbox/guardian сложны в настройке |
| P7. Автоматизация и интеграции | 3 | Goal persistence/background wakes/remote exec/connectors/MCP/ACP есть, но cron/webhook-автоматизаций как продукта нет |
| P8. Зрелость и эксплуатация | 4 | Огромный CI/Bazel/Cargo, схемы, conformance/security-тесты, зрелый Codex-фундамент; но форк 131 crate, тяжёлая сборка, высокая стоимость rebase с upstream, часть функций preview/experimental |

**Итог:** 30/40. Open Interpreter - самый сильный источник по sandbox/execpolicy/guardian/памяти/Goals, но самый тяжёлый для переноса в Node/TS-ядро.

### 4.4.4. Что у Open Interpreter лучше - подробно

#### A. Нативный sandbox на всех трёх ОС
- **macOS:** Seatbelt SBPL-профили: base policy, network policy, read-only platform defaults, preferences policy, credential files, scratch-профили; отдельный `seatbelt_daemon` и тесты TLS/сети/credential files.
- **Linux:** bubblewrap (`bwrap`), `linux-sandbox`, PID namespace, policy transforms, network proxy с контролем сети; `sandbox_integrity` проверяет целостность файлов; violation detection фиксирует файловые/сетевые нарушения.
- **Windows:** `windows-sandbox-rs` + `windows-sandbox-service`, MXC sandbox (`mxc-sandbox`), restricted token/elevated backend, proxy routing, managed MITM CA roots.
- **Почему Грише:** это лучший набор идей для OH-07/GS-02: не просто «запустить в Docker», а политика `workspace-write/read-only`, управление сетью, запрет чтения credential-файлов, запись нарушений и integrity-проверка. В Node/TS можно повторить контракт политики и вызывать внешний sandbox-бинарь/сайдкар (bwrap/seatbelt/Windows sandbox или Codex-подобный executor), не перенося 131 crate Rust.

#### B. Execpolicy как тестируемый DSL
- `codex-rs/execpolicy/README.md`: Starlark-правила `prefix_rule(pattern=[...], decision="allow|prompt|forbidden", justification="...", match=[...], not_match=[...])`; `host_executable(name, paths=[...])` ограничивает basename-fallback абсолютными путями; effective decision = строжайшая из совпавших (`forbidden > prompt > allow`).
- `match`/`not_match` - это unit-тесты правил, валидируемые при загрузке; CLI `codex execpolicy check --rules ...` печатает JSON-результат; поддерживается canonical Unicode matching и миграция banned allow-правил.
- **Почему Грише:** гораздо лучше regex-списков и модели-флага `requires_approval`: правила команд проверяемы, версионируемы, тестируемы и объяснимы в approval-UI (`justification`, `resolvedProgram`). В TS можно сделать JSON/Starlark-совместимый policy engine и CLI check.

#### C. Guardian: автоматический review approvals
- `core/src/guardian`: approval request, review session/manager, reviewer inference, review prompt/evidence, request budget, input budget, routing, shadow mode, score authorization, decision timing.
- Guardian получает ограниченный контекст (root evidence, project instructions, tool call, MCP binding), может автоматически одобрять/отклонять/эскалировать, но core оставляет за собой mandatory review и permissions; есть shadow/score для безопасного включения.
- **Почему Грише:** наш manual approval часто раздражает; Guardian-подход позволяет auto-approve низкорисковых действий с аудитом/лимитами/эскалацией, не отдавая решение одной модели. Внедрять через shadow mode, evidence и строгий allowlist.

#### D. Memory pipeline (episodic extraction + consolidation)
- Phase 1: выбирает недавние eligible rollouts из state DB по claim/age/idle-правилам, извлекает параллельно (с baseline), получает structured output: `raw_memory`, `rollout_summary`, optional `rollout_slug`; redacts secrets; хранит в DB с lease/retry/backoff.
- Phase 2: единственный global lock; выбирает top-N по `usage_count`/recency, синхронизирует `raw_memories.md`, `rollout_summaries/`, считает completion watermark; ведёт memories root как git-baseline, пишет `phase2_workspace_diff.md`; при изменениях запускает consolidation sub-agent с **no approvals, no network, local write only, collab disabled**, затем сбрасывает baseline.
- Read path: инъекция memory developer-instruction, citation parsing, usage telemetry; consolidation может обновлять `MEMORY.md`, `memory_summary.md`, `skills/`.
- **Почему Грише:** это то, чего не хватает нашей SQLite-памяти для «умнения»: эпизодическая память из реальных диалогов → консолидация → usage-приоритизация/дедуп → citations → ограниченный контекст. Наш FTS5/факты остаются основным store, а pipeline можно сделать фоновым и с tenant-scoping.

#### E. Persistent Goals
- `ext/goal`: managed goal document с immutable revision + compare-and-set, token budget, goal tools (`create_goal`/`get_goal`/`update_goal`), автоматические continuation turns, accounting выполненных ходов, no-progress circuit breaker и bounded backoff, continuation prompt, native wake вместо polling.
- **Почему Грише:** длинные задачи/автоматизации/комнаты можно вести как явную цель с бюджетом и прогрессом, а не только как цепочку сообщений; это дополняет наши workflows/reminders и защищает от бесконечных циклов.

#### F. Hooks 14 стадий + MCP hooks
- `codex-rs/hooks`: `PreModelRequest`, `PostModelRequest`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PreCompact`, `PostCompact`, `SessionStart`, `SessionEnd`, `UserPromptSubmit`, `SubagentStart`, `SubagentStop`, `Stop`, `Interrupt`.
- Матчеры для tool/session/compact/subagent/stop, `HookContext` с session/agent/turn/tool полями, `PermissionRequest` hook может влиять на approval, MCP hook executor, output spill, environment hooks, plugin hook declarations.
- **Почему Грише:** расширяет GS-04: нам нужны хуки на model request/response, permission request, compaction, subagent lifecycle и interrupt - это позволяет владельцу добавлятьpolicy/audit/automation без правки ядра.

#### G. Skills, AGENTS.md, portability и external-agent migration
- Portable `.agents/skills`/`~/.agents/skills`, `AGENTS.md`, legacy `.codex/skills`, skill metadata/interface assets/dependencies/implicit mentions, system skills с fingerprint cache.
- `plugin`/`plugin-materialization`/`plugin-archive-verification` поддерживают плагины со skills/MCP/app connectors/hooks, remote plugin sources, marketplace; `external-agent-migration` импортирует конфиги/сессии/скиллы/marketplaces Claude Code/Cursor.
- **Почему Грише:** helps onboarding из Claude/Codex/Cursor, снижает lock-in, даёт стандарт переносимых skills/плагинов и проверку архива плагина. Наши `packages/skills` уже близки по духу, но нет standard migration/portable layout.

#### H. Multi-agent: roles, graph, message board
- `agent-roles`: TOML-файл роли (`name`, `description`, `nickname_candidates`, `developer_instructions`, config overrides); discovery/loader.
- `agent-graph-store`: узлы/рёбра spawn, статусы; `runtime-agent-instance`; `multi_agent_v2` с capacity/residency/eviction; `intersect_effective_permission_profiles` для дочерних агентов; result delivery/completion.
- `message-board`: API/локальный/in-memory/remote board с каналами, постами, тредами, подписками, permissions, MCP bridge; инструменты с лимитами аргументов/ответа.
- **Почему Грише:** если делать «команду Гриши» в комнатах/автоматизациях, это готовая модель: роли, граф задач, долговечный message board, пересечение прав, лимиты резидентности; но внедрять тяжело и нужно ограничить рекурсию/бюджеты.

#### I. Protocol/remote/daemon и Codex SDK compatibility
- `app-server` + `app-server-protocol` + daemon/remote-client/transport: thread/turn API, elicitation pause/resume, event stream, generated JSON/TS schemas; `exec-server` remote/relay/tcp-tunnel; `interpreter acp`; Codex exec protocol compatibility (`new Codex({codexPathOverride: "interpreter"})`), Python/TS SDK, local web chat guide.
- **Почему Грише:** сильный образец для публичного agent API/SDK и remote execution; ACP/Codex compatibility снижает интеграционный барьер, но наш основной протокол должен оставаться под control.

#### J. Provider wire compatibility и harness profiles
- `chat-wire-compat` нормализует провайдерские расширения: `prompt_cache_key` Kimi/OpenAI, `reasoning_content` DeepSeek, thinking-флаги, strict provider quirks; provider catalog генерируется скриптом, а не вручную.
- README описывает `/harness` с профилями под конкретные низкобюджетные модели (claude-code, kimi-code, kimi-cli, qwen-code, deepseek-tui, swe-agent, minimal, native), заявляя, что harness подобран под модель.
- **Почему Грише:** наш routing fast/main/vision и prompt cache layout можно расширить понятием **model harness profile** (system/tool format/reminder/cache/compression/edit conventions), который выбирается по модели/провайдеру и проверяется benchmark'ом, а не один промпт для всех.

#### K. QA/computer-use и realtime WebRTC
- QA skill из README умеет управлять web через `agent-browser` и native apps через `trycua`; `realtime-webrtc` содержит WebRTC session/voice call/audio devices (включая Linux ALSA).
- **Почему Грише:** QA/computer-use - потенциальный skill/плагин для проверки PWA и интерфейсов; WebRTC voice - возможный транспорт для нативного/desktop голоса (у нас сейчас live voice v2 на WebSocket, VC-03).

#### L. Observability и тестовая дисциплина
- `otel`, `otel-trace-websocket`, `analytics`, `rollout-trace`, `direct-tool-timing`, goal/guardian/compaction метрики; huge CI с Bazel/Cargo, schema validation, provider compatibility, MCP conformance, sandbox/integrity/guardian тестами.
- **Почему Грише:** идеи телеметрии по стадиям (model/tool/guardian/compaction) и conformance-тестов provider wire форматов.

### 4.4.5. Что у Open Interpreter хуже или не подходит Грише - подробно

1. **Не персональный секретарь.** Нет PWA/Telegram-комнат, финансов, напоминаний, семейных/бизнес-ролей, голосового live-диалога как продукта; это coding CLI/agent platform.
2. **Огромный форк Codex.** 131 Rust-crate, 11k+ файлов, Bazel/Cargo, 175MB; `FORK_DELTA.md` требует постоянного rebase с upstream OpenAI Codex. Для нашего Node/TS/SQLite VPS-секретаря это несоразмерная сложность и риск.
3. **Нет multi-tenant/RBAC/audit-chain.** Локальные конфиги/сессии/плагины, app-server/remote execution; нет tenant/space/room-ролей, approval-binding к hash, audit chain как у Гриши.
4. **Нет продуктовой автоматизации.** Goals и remote exec есть, но cron/webhook-автоматизаций с шаблонами, доставкой в чат и историей запусков как у Cline/OpenHands нет.
5. **Sandbox复杂 и платформенный.** Seatbelt/bwrap/Windows/MXC имеют разные ограничения и требуют ОС-специфичных бинарей/прав; network proxy/MITM CA и sandbox integrity добавляют эксплуатационную сложность.
6. **Guardian и memory pipeline дорогие/сложные.** Guardian вызывает модель для approvals; memories Phase 1/2 запускают фоновые LLM-вызовы при старте, ведут git-baseline, locks, retries; нужны tenant-scoping/стоимостные лимиты.
7. **Плагины/hooks/MCP исполняют код.** Plugin archive verification/materialization есть, но доверие к источникам и sandbox остаются критичными; внешние MCP/plugins расширяют поверхность атаки.
8. **Multi-agent слишком тяжёл.** Agent graph/message board/residency/eviction - мощно, но для Гриши это overkill без явной продуктовой задачи «команда агентов в комнате».
9. **Harness/harness docs могут опережать исходники.** README заявляет `/harness`-профили; в срезе видны provider wire adapters/external migration, но не все профили явно прослеживаются. Это риск расхождения документации и кода/релизной ветки.
10. **Нет мобильного/PWA-продукта.** Есть CLI/TUI/ACP/SDK и отдельный Interpreter Workstation/локальный web-чат, но нет нашего PWA/офлайн/комнат/голосового контура.
11. **Часть функций preview/experimental.** Execpolicy прямо помечен preview; `oi-kit`-подобные/новые crates и harness-профили могут меняться; поддержка Windows/Linux sandbox различается.
12. **Сложный onboarding.** Пользователь-не-разработчик не настроит sandbox/guardian/execpolicy/plugins; нужны пресеты и простой UX.

### 4.4.6. Сравнение Open Interpreter с Гришей по слоям

| Слой | Open Interpreter | Гриша | Вывод |
|---|---|---|---|
| Продукт | coding CLI/agent harness | PWA/Telegram/комнаты/голос | Гриша продуктово шире |
| Sandbox | нативный macOS/Linux/Windows | host/CLI без ОС-sandbox | OI намного сильнее |
| Execpolicy | Starlark prefix rules + tests | approvals/capabilities/audit | OI даёт готовую policy-механику; Гриша governance шире |
| Context/memory | two-phase episodic memory + citations + Goal | SQLite facts/FTS + compaction | OI сильнее в episodic/consolidation; Гриша в доменной памяти |
| Multi-agent | roles/graph/message board/residency | child conversations/делегирование | OI глубже, но тяжелее |
| Protocol | app-server/ACP/Codex SDK/remote | REST/SSE/WS PWA/Telegram | OI сильнее в external SDK/remote; Гриша в каналах |
| Automations | Goals/remote exec | workflows/reminders/cron | разные модели; OI не cron-продукт |
| Deploy | Rust/Bazel/Cargo 131 crate | Node/TS/SQLite | Гриша легче |

### 4.4.7. Подтверждение по исходникам

- Sandbox: [`codex-rs/sandboxing/src/lib.rs`](https://github.com/OpenInterpreter/open-interpreter/blob/main/codex-rs/sandboxing/src/lib.rs), `seatbelt*`, `linux*`, `bwrap*`, `windows*`, `mxc-sandbox`, `exec-server/src/sandboxed_file_system.rs`, `process-hardening`.
- Execpolicy: [`codex-rs/execpolicy/README.md`](https://github.com/OpenInterpreter/open-interpreter/blob/main/codex-rs/execpolicy/README.md), `codex-rs/execpolicy/src/*`, `codex-rs/execpolicy-rules/src/*`.
- Hooks: [`codex-rs/hooks/src/lib.rs`](https://github.com/OpenInterpreter/open-interpreter/blob/main/codex-rs/hooks/src/lib.rs) (`HOOK_EVENT_NAMES`, 14 стадий, hook context/outcomes/MCP executor).
- Memories: [`codex-rs/memories/README.md`](https://github.com/OpenInterpreter/open-interpreter/blob/main/codex-rs/memories/README.md), `codex-rs/memories/read/src/*`, `codex-rs/memories/write/src/*`, `codex-rs/core/src/memories/*`.
- Goals: [`codex-rs/ext/goal/src/lib.rs`](https://github.com/OpenInterpreter/open-interpreter/blob/main/codex-rs/ext/goal/src/lib.rs), `accounting.rs`, `runtime.rs`, `templates/goals/continuation.md`.
- Guardian: [`codex-rs/core/src/guardian/mod.rs`](https://github.com/OpenInterpreter/open-interpreter/blob/main/codex-rs/core/src/guardian/mod.rs), `review_session*`, `input_budget*`, `request_budget*`, `score_authorization.rs`.
- Multi-agent: [`codex-rs/agent-roles/src/agent_role_config.rs`](https://github.com/OpenInterpreter/open-interpreter/blob/main/codex-rs/agent-roles/src/agent_role_config.rs), `agent-graph-store`, `message-board/src/lib.rs`, `runtime-agent-instance`, `core/src/agent/control/spawn.rs`.
- Skills/plugins/protocol/voice: [`codex-rs/skills/src/lib.rs`](https://github.com/OpenInterpreter/open-interpreter/blob/main/codex-rs/skills/src/lib.rs), `plugin`, `plugin-archive-verification`, `app-server`, `realtime-webrtc`, `chat-wire-compat/src/client.rs`, `FORK_DELTA.md`.
- Проверка вывода: репозиторий клонирован на `2026-12-25`, просмотрены README/FORK_DELTA/docs и исходники; код/тесты Open Interpreter не запускались.

### 4.4.8. Что берём у Open Interpreter

В backlog добавляются `OI-01`-`OI-12`: sandbox policy/backends, execpolicy DSL, guardian reviewer + permission intersection, расширенные hooks, persistent Goals, episodic memory pipeline, agent roles/graph/message board, model harness profiles + wire compat, portable skills/AGENTS.md + external-agent migration, app-server/SDK/ACP/remote protocol, QA/computer-use skill, WebRTC voice transport.

---

## 4.5. Карточка конкурента: Cline

### 4.5.1. Паспорт

| Поле | Значение |
|---|---|
| Репозиторий | https://github.com/cline/cline, Apache-2.0 |
| Звёзды (на 2026-12-25) | ~72.4k, ~8.2k forks, issues ~1.9k |
| Язык/стек | TypeScript/Node 22+, Bun, npm workspaces; React/Next.js UI; Tauri desktop; VS Code extension; CLI/TUI; JetBrains plugin (не open-source); SDK пакеты `@cline/sdk`, `@cline/core`, `@cline/agents`, `@cline/llms`, `@cline/shared`, `@cline/ui` |
| Что это | Автономный coding-агент как IDE-расширение, CLI, desktop, SDK и платформа автоматизаций/команд; ближайший к Грише по стеку (TS/Node) и каналам (Telegram/Slack/Discord и др.) |
| Ключевые части | `sdk/packages/core` (ClineCore, sessions, tools, approvals, hub client, cron, plugins, hooks, teams), `sdk/packages/agents` (stateless Agent runtime), `apps/cli` (CLI/TUI, connectors, schedule, plugin, hub, kanban), `apps/cline-hub` (dashboard), `apps/vscode` (расширение), `apps/examples/desktop-app` (Tauri+Bun+Next.js), `evals/` |
| Особенности | Plan/Act с разными моделями, shadow-git checkpoints, local Hub daemon + durable run queue, cron/one-off/event automations, connectors (Telegram/Slack/Discord/Google Chat/WhatsApp/Linear), plugins/hooks с worker-isolation, subagents/Agent Teams, skills progressive disclosure, ACP, MCP, Kanban с worktree на задачу |

### 4.5.2. Архитектура и как устроен агент

1. **Два уровня SDK.** `@cline/agents` - браузерно-совместимый stateless `Agent` loop: tools, hooks, события, `snapshot()`, usage; `@cline/core` (`ClineCore`) - полный harness: сессии, персистентность, built-in tools, approvals/policies, backend modes, scheduling/automation, плагины, teams, hub. Продукты (CLI, VS Code, desktop, Kanban, custom apps) используют один и тот же harness.
2. **Provider layer.** `@cline/llms` - реестры и каталоги провайдеров, gateway, model metadata с `contextWindow`, `maxTokens`, pricing (включая cacheCreation/cacheRead), capabilities. Поддерживаются Anthropic/OpenAI/Google/Bedrock/Mistral/OpenRouter/Vercel AI Gateway/Azure/Cerebras/Groq/Ollama/LM Studio/OpenAI-compatible.
3. **Hub-and-spoke runtime.** Локальный detached hub daemon (WebSocket/HTTP) координирует сессии и клиентов; `ClineCore` умеет `local`, `hub`, `remote`, `auto`. Hub ведёт durable FIFO run queue per session в SQLite: немедленный ack `{runId, acceptedAt, queuePosition}`, лимит pending (default 32), WAL/busy timeout; при рестарте `queued` переадмитируются, `running` помечаются `interrupted` и не «висят» активными; retention завершённых 7 дней. Есть `--zen` (фоновая сессия), hub dashboard с `ROOM_SECRET`.
4. **Plan / Act.** Plan mode читает/исследует, но не изменяет файлы и обычно блокирует изменяющие shell-команды; Act mode исполняет с сохранённым контекстом планирования; можно задать **отдельную модель** для Plan и Act; `/deep-planning` даёт расширенное планирование с оптимизированным под семейство моделей промптом.
5. **Checkpoints.** Отдельный shadow Git repo, не трогающий историю пользователя; персистентный `GIT_INDEX_FILE` per session в `checkpoint-scratch` для untracked файлов; снапшот после каждого tool use; метаданные latest/history в сессии; restore files / task only / files+task; compare diff; транзакция восстановления через private ref/stash с rollback; reaper scratch-папок старше 14 дней; телеметрия только outcome/duration, без путей/содержимого.
6. **Контекст и compaction.** Есть basic и agentic compaction: пороги/trigger ratio, `preserveRecentTokens`, целевой ratio, budget projection, извлечение file ops, folding предыдущего summary, summarizer config, overflow recovery (при ошибке контекста принудительно детерминированный basic), `previousRequestInputTokens` как floor к оценке; summarizer должен быть text-only без provider-tools; image-aware serialization; cash on prompt cache в документации.
7. **Skills и rules.** Skills: `.cline/skills`, `.clinerules/skills`, `.claude/skills`, `~/.cline/skills`; progressive disclosure: metadata ~100 токенов на skill всегда, SKILL.md (<5k токенов) при срабатывании, ресурсы/скрипты по требованию; explicit slash-команды; enable/disable. Rules: `.clinerules` всегда активны, могут быть conditional по файлам/папкам; Memory Bank - внешняя markdown-методология, не встроенный движок памяти.
8. **Tools и approvals.** Built-ins: `read_files`, `search_codebase`, `run_commands`, `fetch_web_content`, `apply_patch`, `editor`, `skills`, `ask_question`, `submit_and_exit`; MCP tools; custom `createTool` с zod. Tool policies: `autoApprove`, `enabled`, динамический `requestToolApproval`; UI Auto-Approve по категориям (read/edit workspace/all, safe/all commands, browser, MCP), YOLO. **Важно:** Cline не использует фиксированный allowlist команд; модель помечает `requires_approval` по аргументам (примеры, не гарантии).
9. **Plugins и hooks.** Плагин - TS-модуль/пакет с manifest capabilities: `tools`, `commands`, `rules`, `messageBuilders`, `providers`, `automationEvents`, `hooks`; lifecycle validate/setup/activate, регистрация один раз на сессию. Runtime hooks: `beforeRun`, `afterRun`, `beforeModel`, `afterModel`, `beforeTool` (может `{stop, reason}`), `afterTool` (может заменить результат), `onEvent`. Файловые hooks (`~/.cline/hooks`, `.cline/hooks`, `--hooks-dir`) запускают subprocess и могут блокировать tool. Плагины исполняются в per-session worker threads с timeout/failure containment; это crash-isolation, не security boundary; opt-in `sandbox` subprocess mode; установка из npm/git/ref/local/file URL.
10. **Subagents и Agent Teams.** Subagent (`spawn_agent`/`start_subagent`): отдельный context window, свой prompt, tools текущего режима, возвращает отчёт, токены/стоимость суммируются; может спавнить своих subagents; MCP tools не получает; approval на `spawn_agent` покрывает всё, что делает subagent. Agent Teams (`/team`, `enableAgentTeams`): persistent team с task board, mailbox, mission log; coordinator tools `team_spawn_teammate`, `team_delegate_task`, `team_check_status`, `team_get_result`; состояние переживает сессии, доступно в CLI/Kanban/SDK, не в VSCode/JetBrains; отключается в `--yolo`.
11. **Automations.** Hub-backed cron/one-off/event; Markdown frontmatter specs в `~/.cline/cron` или `.cline/cron` (`*.cron.md`, `events/*.event.md`, прочие - one_off); поля: trigger, schedule/timezone, prompt, modelSelection, tools.enabled/names, extensionLoading (`isolated|direct`), mode (`act|plan|yolo`, default yolo), timeout, maxParallel, tags, systemPrompt, filters/debounceMs/cooldownMs для event; история исполнений с status/duration/tokens/cost, статистика, pause/resume/trigger/update/delete/export/import; доставка результата в чат через connector/thread binding; plugins могут объявлять automation events.
12. **Connectors.** `cline connect telegram|slack|discord|gchat|whatsapp|linear`; входящее сообщение создаёт/продолжает сессию; Slack thread ↔ session; thread bindings; `--allowed-user-id` или `--hook-command` для allow/deny по sender; webhook/socket modes; результаты schedule могут доставляться в нужный чат. Без allowlist всё auto-approved (явное предупреждение в docs). Hub обязателен.
13. **ACP, MCP, Kanban, Desktop.** `cline --acp` (Zed/JetBrains/Neovim/Emacs/др.): Plan/Act, model picker, permissions через клиент, session resume, images; по умолчанию tools не auto-approved (в ACP). MCP servers/OAuth/плагины. Kanban (research preview): каждый таск - отдельный git worktree + terminal, параллельные агенты, зависимости, inline diff review, auto-commit/PR, работает с Cline CLI/Claude Code/Codex/OpenCode. Desktop: Tauri shell + Bun sidecar + Next.js UI, macOS/Windows, SSH remote? (docs `cline-desktop-ssh`).
14. **Тесты/evals.** `evals/` содержит architecture, cline-bench e2e, smoke tests, tool-precision benchmarks, analysis; огромное количество Vitest/Playwright/SDK тестов; `.agents/skills` с инструкциями для разработчиков.

### 4.5.3. Скоринг для Гриши

| Измерение | Балл | Развёрнутое обоснование |
|---|---:|---|
| P1. Продуктовая близость | 3 | Coding-агент, но платформа шире: connectors в Telegram/Slack/Discord/WhatsApp/Linear, scheduling, teams, hub, Kanban. Всё равно dev-first, нет комнат/финансов/семьи/голоса/PWA |
| P2. Каналы и UX | 4 | VS Code, JetBrains, CLI/TUI, desktop macOS/Windows, hub dashboard, ACP и 6+ messaging connectors. Нет PWA/offline/комнат и голосового ассистента |
| P3. Agent loop и события | 4 | Stateless Agent + полноценный ClineCore harness, session persistence, event stream, hub durable run queue, checkpoint/restore, Plan/Act. Нет event-sourcing/seq-replay уровня OpenHands/OI |
| P4. Контекст и память | 4 | Сильная compaction (basic/agentic, overflow recovery, budget projection, file ops), progressive skills, conditional rules, message builders. Долговременная память - Memory Bank вручную, нет SQLite-фактов/цитат/usage-консолидации |
| P5. Инструменты и sandbox | 3 | Много built-in/MCP/browser/worktree инструментов, Kanban/worktree, checkpoints; но локальное исполнение без OS-sandbox, plugins worker не security boundary |
| P6. Безопасность | 3 | Tool policies/approvals/hooks/blocking, checkpoints, ACP approvals. Но `requires_approval` определяется моделью, YOLO/расписания по умолчанию yolo, connectors auto-approve без allowlist, subagent получает blanket approval, нет sandbox/audit-chain/multi-tenant RBAC |
| P7. Автоматизация и интеграции | 5 | Лучший из четырёх по продуктовой автоматизации: cron/one-off/event specs, filters/debounce/cooldown, timezone, concurrency/timeout, history/stats, export/import, chat delivery, plugin event types, connectors |
| P8. Зрелость и эксплуатация | 4 | 72k звёзд, Apache-2.0, огромный набор тестов/evals/бенчмарков, несколько поверхностей и enterprise cloud; но монорепо сложный, части closed-source (JetBrains), много experimental/rapid changes, docs местами расходятся |

**Итог:** 30/40. Cline - **самый практичный для Гриши по стеку и продуктовым паттернам**: TypeScript/Node 22, connectors, scheduling, hub/queue, checkpoints, plugins/hooks, skills, teams. Но security defaults и отсутствие sandbox требуют жёсткой адаптации.

### 4.5.4. Что у Cline лучше - подробно

#### A. Plan/Act с разными моделями и сохранением контекста
- Plan mode - исследование и план без изменения файлов; Act mode - исполнение с тем же контекстом; можно назначить отдельные модели для Plan и Act (пример: сильная модель планирует, быстрая/дешёвая исполняет); `/deep-planning` делает расширенный план с учётом файлов/зависимостей и вопросов.
- **Почему Грише:** это дешёвый и понятный способ повысить качество сложных задач и снизить стоимость: дорогая модель думает, дешёвая применяет. В комнатах/автоматизациях можно явно показывать «План» и «Действие», требовать подтверждение плана перед опасными шагами.
- **Источник:** [`docs/core-workflows/plan-and-act.mdx`](https://github.com/cline/cline/blob/main/docs/core-workflows/plan-and-act.mdx).

#### B. Shadow-git checkpoints с restore-транзакциями
- Checkpoints пишут снапшоты в отдельный shadow Git repo, не меняя git-историю пользователя; сохраняют и untracked файлы через per-session `GIT_INDEX_FILE` scratch; после каждого tool use есть checkpoint; доступны Compare, Restore files / task only / files+task; restore выполняется транзакционно через private ref/stash с rollback при ошибке; есть reaper scratch-папок (14 дней) и телеметрия cost/outcome без путей.
- **Почему Грише:** лучше, чем AI-05 «просто commit»: не засоряет git пользователя, покрывает untracked, даёт отдельные режимы отката кода и/или диалога, имеет безопасную транзакцию восстановления. Подходит для workspace/host-задач и авто-режимов.
- **Источник:** [`docs/core-workflows/checkpoints.mdx`](https://github.com/cline/cline/blob/main/docs/core-workflows/checkpoints.mdx), [`checkpoint-hooks.ts`](https://github.com/cline/cline/blob/main/sdk/packages/core/src/hooks/checkpoint-hooks.ts), [`checkpoint-restore.ts`](https://github.com/cline/cline/blob/main/sdk/packages/core/src/session/checkpoint-restore.ts).

#### C. Hub daemon + durable run queue
- Detached local hub (WebSocket/HTTP) с backend modes `local/hub/remote/auto`, несколькими клиентами и общими сессиями; durable FIFO очередь запусков на SQLite: immediate ack, per-session limit (default 32), WAL/busy timeout, восстановление queued после рестарта, `running -> interrupted` (не притворяется живым), retention 7 дней; `--zen` для фоновых сессий; dashboard с `ROOM_SECRET`.
- **Почему Грише:** наша очередь ходов/воркеров уже есть, но Cline показывает хороший контракт «принял run сразу, выполнил позже, пережил рестарт, не потерял accepted work» — полезно для PWA/Telegram/automations/голоса. Hub-архитектура также подсказывает, как разделить API-процесс и runtime-воркеры.
- **Источник:** [`docs/sdk/clinecore.mdx`](https://github.com/cline/cline/blob/main/docs/sdk/clinecore.mdx), [`hub-run-queue.ts`](https://github.com/cline/cline/blob/main/sdk/packages/core/src/hub/server/hub-run-queue.ts), [`apps/cline-hub/README.md`](https://github.com/cline/cline/blob/main/apps/cline-hub/README.md).

#### D. Автоматизации как файлы + durable scheduler
- Markdown/YAML specs в `.cline/cron`/`~/.cline/cron`: `schedule` (cron+timezone), `one_off`, `event` (eventType, filters, debounceMs, cooldownMs); настройки mode/timeout/maxParallel/tags/systemPrompt/tools/model; SQLite store, history/status/duration/tokens/cost, stats, pause/resume/trigger/update/delete/export/import; доставка финального ответа в Telegram/Slack и др. через connector/thread binding; плагины могут добавлять automation event types.
- **Почему Грише:** это готовый продукт-паттерн поверх наших workflows/reminders: файловые specs + UI + durable runner + доставка в комнату/канал + история/стоимость. Для Гриши легко сделать Markdown-спеки в workspace/room и кнопки PWA, а не только БД-формы.
- **Источник:** [`docs/cli/scheduling.mdx`](https://github.com/cline/cline/blob/main/docs/cli/scheduling.mdx), [`schedule-service.ts`](https://github.com/cline/cline/blob/main/sdk/packages/core/src/cron/service/schedule-service.ts), [`cron-spec-parser.ts`](https://github.com/cline/cline/blob/main/sdk/packages/core/src/cron/specs/cron-spec-parser.ts).

#### E. Connectors как единый адаптер каналов
- Telegram/Slack/Discord/Google Chat/WhatsApp/Linear; входящее сообщение → session; Slack thread ↔ session; thread bindings; `--allowed-user-id`/`--hook-command` для sender-policy; webhook/socket modes; schedule delivery в нужный чат; hub обязателен. Несмотря на рискованный default без allowlist, архитектура адаптеров/привязок полезна.
- **Почему Грише:** у нас сильный Telegram/PWA, но нет универсального adapter registry для Slack/Discord/WhatsApp/Linear и привязки тред→комната/сессия + доставка автоматизаций. Можно взять модель connector host/thread bindings, но с нашей авторизацией/approvals/rooms и allowlist по умолчанию.
- **Источник:** [`docs/cli/connectors.mdx`](https://github.com/cline/cline/blob/main/docs/cli/connectors.mdx), `apps/cli/src/connectors/*`.

#### F. Plugin worker isolation, capability manifest и per-session policy
- Плагины объявляют `manifest.capabilities` (`tools`, `commands`, `rules`, `messageBuilders`, `providers`, `automationEvents`, `hooks`); registry проверяет соответствие capability и handler, проводит resolve/validate/setup/activate, замораживает регистрацию на сессию.
- Плагины работают в per-session worker threads: timeout, uncaught error/rejection/exit изолируются, plugin помечается failed и выключается, другие продолжают; stdout/console не портит JSON-RPC; данные через thread boundary должны быть plain data; **это crash isolation, не security boundary**; есть opt-in subprocess `sandbox` mode; ошибки видны в CLI/config/hub, есть reload.
- **Почему Грише:** у нас skills/CLI-tools/плагины будут расширяться; worker isolation + capability manifest + per-session policy + диагностика сбоев — практичный паттерн. Но для реальной безопасности нужен sandbox/approval, а не worker.
- **Источник:** [`docs/customization/plugins.mdx`](https://github.com/cline/cline/blob/main/docs/customization/plugins.mdx), [`docs/sdk/plugins.mdx`](https://github.com/cline/cline/blob/main/docs/sdk/plugins.mdx), [`plugin-runtime.ts`](https://github.com/cline/cline/blob/main/sdk/packages/core/src/extensions/plugin/plugin-runtime.ts).

#### G. Runtime hooks + message builders
- Runtime hooks: `beforeRun`, `afterRun`, `beforeModel`, `afterModel`, `beforeTool` (stop/reason), `afterTool` (replace result), `onEvent`; плагины могут менять provider-bound messages через `registerMessageBuilder` (кастомная compaction/redaction/context shaping), а файловые hooks запускают subprocess.
- **Почему Грише:** кроме GS-04/OI-04 нам полезен слой message builders: редактирование контекста перед моделью (redaction секретов, кастомная компакция, обрезка/подстановка) в одном пайплайне с safety builder. Это даёт управляемую кастомизацию без форка core.
- **Источник:** [`docs/sdk/plugin-examples.mdx`](https://github.com/cline/cline/blob/main/docs/sdk/plugin-examples.mdx), `.agents/skills/cline-sdk/references/plugins/REFERENCE.md`, `sdk/packages/core/src/extensions/context/*`.

#### H. Agentic compaction с overflow recovery
- Basic/agentic стратегии; бюджет запроса, trigger/preserve/target ratios; `previousRequestInputTokens` floor; project messages под target; извлекает file ops; сворачивает previous summary; суммаризатор может быть отдельной моделью, но обязан быть text-only без provider-tools; при `overflowRecovery` форсируется детерминированный basic, чтобы восстановление не зависело от ещё одного успешного LLM-запроса; image-aware сериализация; checkpoints позволяют откатить состояние до суммаризации.
- **Почему Грише:** наш compactionV2/context-policy может позаимствовать overflow recovery + budget projection + file ops extraction и явный запрет provider-tools для суммаризатора. Это ближе к нашему TS-стеку, чем Python-реализации Goose/OI.
- **Источник:** [`compaction.ts`](https://github.com/cline/cline/blob/main/sdk/packages/core/src/extensions/context/compaction.ts), [`agentic-compaction.ts`](https://github.com/cline/cline/blob/main/sdk/packages/core/src/extensions/context/agentic-compaction.ts), [`summarize-conversation.ts`](https://github.com/cline/cline/blob/main/sdk/packages/core/src/extensions/context/summarize-conversation.ts).

#### I. Skills progressive disclosure и conditional rules
- Skills: metadata ~100 токенов всегда, тело <5k при активации, ресурсы по требованию; slash-команды; enable/disable; `.cline/skills`, `.clinerules/skills`, `.claude/skills`, глобальные; правила `.clinerules` всегда активны и могут быть conditional; Memory Bank - структурированные markdown-документы (projectbrief/activeContext/progress и т.д.).
- **Почему Грише:** у нас уже есть skills/packs/rooms rules, но можно взять метрику бюджета (100 токенов metadata, <5k тело), slash-триггеры, conditional rules по файлам/папкам и понятную структуру ресурсов. Memory Bank хорош как **экспортируемый/человекочитаемый слой**, но не как основная память.
- **Источник:** [`docs/customization/skills.mdx`](https://github.com/cline/cline/blob/main/docs/customization/skills.mdx), [`docs/features/auto-compact.mdx`](https://github.com/cline/cline/blob/main/docs/features/auto-compact.mdx), [`docs/best-practices/memory-bank.mdx`](https://github.com/cline/cline/blob/main/docs/best-practices/memory-bank.mdx).

#### J. Subagents и Agent Teams (как минимум — UX/оркестрация)
- Subagent получает отдельный контекст, инструменты режима и возвращает отчёт; Agent Teams - persistent task board + mailbox + mission log, coordinator-инструменты, resume across sessions, хранится в `~/.cline/data/db/teams.db` (в SDK-доке упоминаются JSON-файлы в `~/.cline/data/teams/...`, что подчёркивает необходимость проверять актуальную реализацию).
- **Почему Грише:** Teams - хороший UX-ориентир для «комнаты с командой Гриши»: доска задач, почта между агентами, журнал миссии, возобновление. Но guardrails у Cline слабее, чем у Goose/OI; брать нужно идею и UI, а ограничения — из GS-08/OI-06/CL-06.
- **Источник:** [`docs/features/subagents.mdx`](https://github.com/cline/cline/blob/main/docs/features/subagents.mdx), [`docs/cli/agent-teams.mdx`](https://github.com/cline/cline/blob/main/docs/cli/agent-teams.mdx), [`team-session-coordinator.ts`](https://github.com/cline/cline/blob/main/sdk/packages/core/src/session/team/team-session-coordinator.ts).

#### K. Kanban с isolated worktrees
- Research preview: каждая карточка - отдельный git worktree + terminal; параллельные агенты; зависимости между задачами; inline-комментарии к diff; auto-commit/PR; сайдбар-чат для декомпозиции; совместимость с Cline/Claude Code/Codex/OpenCode.
- **Почему Грише:** если будем делать параллельные рабочие задачи/автоматизации, worktree-per-task - понятный способ изоляции изменений без копирования репозитория; можно применять к workspace-задачам, не только coding.
- **Источник:** [`docs/usage/kanban.mdx`](https://github.com/cline/cline/blob/main/docs/usage/kanban.mdx).

#### L. ACP/MCP/SDK и тестовый контур
- `cline --acp` даёт Plan/Act, model picker, permission UI, session resume, images, org switching; ACP default auto-approve=false. SDK разделяет stateless `Agent` и полный `ClineCore`; события уровней AgentRuntime/CoreSession; OTel; model metadata; cost/usage; `evals/` с cline-bench, tool-precision, smoke/e2e.
- **Почему Грише:** хороший ориентир по разделению «лёгкий агентный loop» и «полный harness/session», по контрактам событий и по eval-инфраструктуре; ACP и MCP уже обсуждаются в OH-08/GS-13/OI-10.

### 4.5.5. Что у Cline хуже или не подходит Грише - подробно

1. **Dev/coding-first продукт.** Нет комнат/пространств с ролями, финансов, семейных сценариев, голосового live-диалога, PWA-офлайна и пользовательской памяти уровня Гриши; connectors - скорее адаптеры чатов, чем multi-user room-платформа.
2. **Нет локального OS-sandbox.** Команды/файлы исполняются на хосте; checkpoints позволяют откатить последствия, но не предотвращают вред; plugins worker threads - crash isolation, не security boundary; cloud sandbox есть отдельно, но не локальный контур.
3. **Опасные defaults и model-driven approvals.** `requires_approval` у команды определяет сама модель по аргументам, а не детерминированный policy; YOLO отключает всё; scheduled runs по умолчанию `yolo` и сами одобряют свои tool calls; connectors без `--allowed-user-id`/`--hook-command` auto-approve всё; SDK toolPolicies для неописанных tools по умолчанию enabled+auto-approved. Для Гриши такие defaults недопустимы.
4. **Subagent/Teams guardrails слабее.** Subagent может спавнить subagent'ов; approval на `spawn_agent` покрывает все действия subagent; MCP tools недоступны; нет permission intersection/cap на recursive depth/budget как у OI/Goose; Teams работают не на всех поверхностях (нет VSCode/JetBrains) и отключены в yolo.
5. **Память проще.** Memory Bank - ручная markdown-методология; Auto Compact - суммаризация; нет SQLite-фактов, FTS/цитат, usage-based episodic memory, tenant/room-scoped памяти. Для персонального секретаря это серьёзный минус.
6. **Нет обязательного audit-chain/RBAC/multi-tenant.** Hub dashboard - пример с общим `ROOM_SECRET`, не production admin; локальный CLI single-user; enterprise cloud/SSO закрывает часть задач, но open-source ядро не даёт наших tenant/space/room/approval-binding/audit.
7. **Сложный монорепозиторий и много поверхностей.** 4586 файлов/127MB, CLI/TUI, VS Code, JetBrains (closed), desktop (Tauri+Bun+Next.js), hub, SDK, cloud, Kanban, connectors, scheduling; поддерживать всё это в одном продукте дорого; часть функций experimental/rapid preview.
8. **Плагины и hooks = supply chain.** Установка plugins из npm/git/file/local, hooks subprocess, worker sharing env/native; worker isolation не защищает от вредоносного кода/утечки env; opt-in sandbox mode не применяет per-session plugin policy и требует runtime; нужен strict trust/pin/approval.
9. **Checkpoints тяжёлые и не откатывают внешние эффекты.** Shadow git snapshots после каждого tool use могут быть дороги для больших репозиториев (docs предупреждают); удалённые API/БД/сеть не откатываются; scratch reaper 14 дней; restore-транзакции сложны.
10. **Docs/реализация местами расходятся.** Agent Teams в CLI docs хранятся в `~/.cline/data/db/teams.db`, в SDK reference - JSON-файлы в `~/.cline/data/teams/<team>/`; global skill precedence над project; `requires_approval` model-driven. Нужно проверять код перед переносом.
11. **Нет встроенного hard budget.** SDK даёт `maxTokensPerTurn`, `maxIterations`, usage-события и пример ручного abort по `totalCost`; scheduling хранит cost, но жёсткий per-run USD cap не является встроенной политикой. Нужен наш `maxBudgetPerRun`.
12. **Connectors/automation завязаны на hub.** Connectors и schedule требуют запущенного hub; webhook modes требуют публичный URL/TLS; без правильной настройки exposure опасен. Наш единый API уже является такой платформой, но перенос требует аккуратности.
13. **Закрытые части и vendor-coupling.** JetBrains plugin не open-source; Cline Cloud/Enterprise/ClinePass/провайдерские аккаунты создают частичную зависимость от вендора; нужно брать только open-source паттерны, не завязываться на Cline Cloud.

### 4.5.6. Сравнение Cline с Гришей по слоям

| Слой | Cline | Гриша | Вывод |
|---|---|---|---|
| Стек | TS/Node 22, Bun, SDK | TS/Node, Hono, SQLite | Ближайший к нам, легче всего перенимать код/паттерны |
| Продукт | IDE/CLI/desktop coding agent + automation/connectors | PWA/Telegram/комнаты/голос/секретарь | Гриша продуктово шире; Cline - эталон каналов/автоматизаций |
| Plan/Act | Явные режимы + разные модели | Planning/decision-core без явного UX | Cline проще и понятнее |
| Checkpoints | Shadow git + restore transactions | Git-less; AI-05/OH-07 | Cline намного сильнее |
| Hub/queue | detached hub + durable FIFO queue | API worker + turn queue | Cline даёт готовый контракт durable admission/recovery |
| Context | basic/agentic compaction + budget projection | context-policy/compactionV2 + cache layout | Cline сильнее в recovery/agentic; Гриша - в cache/доменной памяти |
| Память | Memory Bank (manual) | SQLite facts/FTS/rooms | Гриша сильно сильнее |
| Automations | file specs + cron/one-off/event + delivery | workflows/reminders/cron | Cline сильнее в UX/файловых спеках/доставке |
| Plugins/hooks | manifest + worker isolation + hooks | skills/CLI-tools/plugins зарождаются | Cline даёт готовую модель расширений |
| Security | model-driven approval, no sandbox | capabilities/approvals/audit/rooms | Гриша сильнее в governance; Cline слабее в sandbox |
| Каналы | VS Code/JetBrains/CLI/desktop/6 connectors | PWA/Telegram/Mini App/voice | Гриша сильнее в personal/mobile; Cline шире в team/dev channels |

### 4.5.7. Подтверждение по исходникам

- Plan/Act, checkpoints, auto-approve, subagents, teams, scheduling, connectors: [`docs/core-workflows/plan-and-act.mdx`](https://github.com/cline/cline/blob/main/docs/core-workflows/plan-and-act.mdx), [`checkpoints.mdx`](https://github.com/cline/cline/blob/main/docs/core-workflows/checkpoints.mdx), [`auto-approve.mdx`](https://github.com/cline/cline/blob/main/docs/features/auto-approve.mdx), [`subagents.mdx`](https://github.com/cline/cline/blob/main/docs/features/subagents.mdx), [`agent-teams.mdx`](https://github.com/cline/cline/blob/main/docs/cli/agent-teams.mdx), [`scheduling.mdx`](https://github.com/cline/cline/blob/main/docs/cli/scheduling.mdx), [`connectors.mdx`](https://github.com/cline/cline/blob/main/docs/cli/connectors.mdx).
- SDK/runtime/events/plugins/tools: [`docs/sdk/overview.mdx`](https://github.com/cline/cline/blob/main/docs/sdk/overview.mdx), [`clinecore.mdx`](https://github.com/cline/cline/blob/main/docs/sdk/clinecore.mdx), [`plugins.mdx`](https://github.com/cline/cline/blob/main/docs/sdk/plugins.mdx), [`events.mdx`](https://github.com/cline/cline/blob/main/docs/sdk/events.mdx), [`tools.mdx`](https://github.com/cline/cline/blob/main/docs/sdk/tools.mdx), [`sdk/packages/core/src/ClineCore.ts`](https://github.com/cline/cline/blob/main/sdk/packages/core/src/ClineCore.ts), `sdk/packages/agents/src/agent-runtime.ts`.
- Checkpoints/compaction/cron/hub/teams: [`checkpoint-hooks.ts`](https://github.com/cline/cline/blob/main/sdk/packages/core/src/hooks/checkpoint-hooks.ts), [`checkpoint-restore.ts`](https://github.com/cline/cline/blob/main/sdk/packages/core/src/session/checkpoint-restore.ts), [`compaction.ts`](https://github.com/cline/cline/blob/main/sdk/packages/core/src/extensions/context/compaction.ts), [`agentic-compaction.ts`](https://github.com/cline/cline/blob/main/sdk/packages/core/src/extensions/context/agentic-compaction.ts), [`schedule-service.ts`](https://github.com/cline/cline/blob/main/sdk/packages/core/src/cron/service/schedule-service.ts), [`hub-run-queue.ts`](https://github.com/cline/cline/blob/main/sdk/packages/core/src/hub/server/hub-run-queue.ts), [`team-session-coordinator.ts`](https://github.com/cline/cline/blob/main/sdk/packages/core/src/session/team/team-session-coordinator.ts).
- Plugins/skills/Kanban/ACP/evals: [`plugin-runtime.ts`](https://github.com/cline/cline/blob/main/sdk/packages/core/src/extensions/plugin/plugin-runtime.ts), [`docs/customization/skills.mdx`](https://github.com/cline/cline/blob/main/docs/customization/skills.mdx), [`docs/usage/kanban.mdx`](https://github.com/cline/cline/blob/main/docs/usage/kanban.mdx), [`docs/usage/acp.mdx`](https://github.com/cline/cline/blob/main/docs/usage/acp.mdx), [`evals/README.md`](https://github.com/cline/cline/blob/main/evals/README.md), [`evals/ARCHITECTURE.md`](https://github.com/cline/cline/blob/main/evals/ARCHITECTURE.md), [`apps/cline-hub/README.md`](https://github.com/cline/cline/blob/main/apps/cline-hub/README.md).
- Проверка вывода: репозиторий клонирован на `2026-12-25`, просмотрены docs и исходники; код/тесты Cline не запускались.

### 4.5.8. Что берём у Cline

В backlog добавляются `CL-01`-`CL-12`: Plan/Act с разными моделями, shadow-git checkpoints, hub/durable run queue, file-based automations, connectors/thread bindings, teams/subagent guardrails, plugin isolation/capability/policy, runtime hooks/message builders, agentic compaction/overflow recovery, skills/rules budgets, worktree-per-task Kanban, ACP/SDK eval patterns.

---

## 5. Adoption backlog

Формат ID: `OH-xx` для OpenHands, `GS-xx` для Goose, `AI-xx` для Aider, `OI-xx` для Open Interpreter, `CL-xx` для Cline, `VC-xx` для voice-конкурентов, `BH-xx` для Breezy/Hermes, `XX-xx` для будущих.

### 5.1. OpenHands (рекомендации, которые нужно взять)

| ID | Идея | Источник OpenHands | Куда в Грише | Польза | Сложность | Риск | Приоритет | Статус |
|---|---|---|---|---|---|---|---|---|
| **OH-01** | Event replay cursor: durable `seq`, reconnect с последнего непрерывного seq, дедупликация replay, разделение durable/progress | `src/utils/session-seq-cursor.ts`, `src/contexts/conversation-websocket-context.tsx` | `packages/client-runtime`, PWA/комнаты/голос, API SSE/WS | Высокая: надёжные reconnect без пропусков/дублей | M | Низкий | P1 | `proposed` |
| **OH-02** | Progressive-disclosure skills: каталог name/description/location/triggers в промпте; keyword/task/path triggers; единый `disabled_skills`; ресурсы `scripts/references/assets`; каталог `SKILL.md` для ACP | `openhands/sdk/skills/skill.py`, `context/agent_context.py`, `agent/acp_skills.py` | `packages/skills`, `context-builder.ts`, PWA skills/rooms | Высокая: меньше токенов, точнее подгрузка, совместимость со skill-стандартом | M | Средний | P1 | `proposed` |
| **OH-03** | Детерминированные security analyzers: shell AST/семантика, паттерны `rm -rf`, `curl|sh`, `dd of=/dev`, `eval/exec`; policy rails fetch→exec; `HIGH/UNKNOWN -> approval`; сканировать args отдельно от reasoning | `openhands/sdk/security/defense_in_depth/*`, `security/analyzer.py` | `packages/cli-tools`, approvals/security API, host/MCP/CLI tools | Высокая: защита host/CLI до выполнения | M | Средний | P1 | `proposed` |
| **OH-04** | Automations как продукт: cron/schedule + event/webhook (HMAC signature, payload filter) + run history + статусы/отмена/повтор + `max_budget_per_run` + templates/export/import + KV | Agent Canvas automation API/types; Automation Server | workflows/reminders + новый automation-слой API/PWA | Высокая: продуктовая автоматизация | M-L | Средний | P1 | `proposed` |
| **OH-05** | Planning mode: отдельный planning-контекст/сокет, план как артефакт, approve плана перед исполнением, отдельный бюджет/модель | `planning_file_editor`, `plan-file.ts`, planning socket в Canvas | PWA/Telegram orchestration, turn worker | Высокая: качество сложных задач, управляемый расход | M | Средний | P2 | `proposed` |
| **OH-06** | Child conversations / subagents: изолированный контекст, краткий итог/артефакты родителю, бюджеты и лимиты | `child_conversation`, `delegate` tools; parent/child conversation model | `packages/secretary-core`, turn worker, AI tools | Высокая: чистота контекста и экономия токенов | M | Средний | P2 | `proposed` |
| **OH-07** | Workspace/Runtime abstraction: local/container/remote runtime, conversation-scoped lifecycle create/release, sandbox для CLI/host tools (Docker/runsc), лимиты CPU/RAM/FS/network/time | SDK `workspace/*`, `remote_workspace_mixin.py`, Agent Server docker runtime | `packages/cli-tools`, host tools API, deploy | Очень высокая: безопасность | L | Высокий | P2 | `proposed` |
| **OH-08** | ACP-адаптер: внешний агент как backend/специалист через JSON-RPC stdio, credentials через secret store, sandbox + approvals, трансляция событий в наши события/traces | Agent Canvas ACP docs/service, SDK ACP subprocess | новый `packages/acp` + runtime selection | Средняя/высокая: доступ к Claude Code/Codex/Gemini | L | Средний/высокий | P2 | `proposed` |
| **OH-09** | Улучшения condenser: `CondensationSummaryEvent` как событие, `keep_first`, hard/soft condense, retry/scaling, auxiliary fast-модель; при этом сохранить нашу SQLite memory | `llm_summarizing_condenser.py`, `pipeline_condenser.py` | `context-policy`, `context-builder`, token-efficiency | Средняя/высокая: стабильность длинных диалогов | S-M | Средний | P2 | `proposed` |
| **OH-10** | Task tracker + usage/cost panel + dev cockpit: видимые шаги, usage breakdown cache hit/miss/tools/cost, файлы/diff/terminal для рабочих сессий | Canvas task-tracking, usage panel, files/diff/terminal components | PWA screens/thread/inspector, observability | Средняя: прозрачность и контроль | S-M | Низкий | P3 | `proposed` |
| **OH-11** | Verification-подход: verification skills/чек-листы, mock-LLM e2e, Docker e2e, live e2e, evidence-артефакты, testing matrix | `.agents/skills/verify-openhands`, `docs/TESTING_MATRIX.md`, e2e suites | evals/e2e, docs, scripts | Средняя: меньше регрессов | S | Низкий | P3 | `proposed` |

#### Детальные критерии приёмки по OH-пунктам

- **OH-01:** reconnect во время разрыва не теряет и не дублирует события; тест с пропуском/перестановкой seq; UI показывает reconnect и replay без дублей.
- **OH-02:** тело skill не попадает в промпт, пока не сработал trigger/чтение; keyword/task/path triggers покрыты тестами; deny-list перекрывает user/room/space/pack; расход токенов на skills не растёт.
- **OH-03:** опасные shell-паттерны и policy rails дают `HIGH/UNKNOWN` и требуют approval; исполняемые аргументы и reasoning сканируются раздельно; ложные срабатывания на обычных командах не растут.
- **OH-04:** webhook с неверной подписью отклоняется; фильтр события работает; run останавливается по бюджету; история/повтор/отмена работают; шаблон экспортируется/импортируется.
- **OH-05:** сложная задача создаёт план-артефакт, исполнение ждёт approve (если включено), planning-контекст не засоряет основной диалог, лимиты соблюдаются.
- **OH-06:** child-задача не раздувает основной контекст; родитель получает краткий результат; лимит вложенности/бюджета соблюдается.
- **OH-07:** CLI/host tool исполняется в sandbox, не имеет доступа к лишней ФС/сети, runtime освобождается после задачи; host mode нельзя включить случайно.
- **OH-08:** внешний ACP-агент запускается только с явного разрешения, получает ограниченный workspace и секреты, его события видны в trace; без credentials/агента — понятная ошибка.
- **OH-09:** summary создаётся отдельной fast-моделью; `keep_first` сохраняется; hard reset не теряет system prompt; condensation виден в истории; расход на суммаризацию ограничен.
- **OH-10:** task tracker показывает шаги и статусы; usage breakdown показывает cache hit/miss, tools, cost; UI не ломает мобильную вёрстку.
- **OH-11:** testing matrix и evidence-артефакты зафиксированы; mock/docker/live прогоны разделены; регрессии ловятся до релиза.

### 5.2. Ранее зафиксированные рекомендации из voice-конкурентов

| ID | Идея | Источник | Куда в Грише | Статус |
|---|---|---|---|---|
| **VC-01** | Interruption/barge-in: единый interrupt отменяет локальное воспроизведение, очередь TTS, in-flight синтез и (при необходимости) LLM-ответ | Pipecat `InterruptionFrame` | `live-session.ts`, PWA `voice/playback.ts` | частично `adopted` (live voice v2) |
| **VC-02** | В контекст следующего запроса попадает только реально произнесённый текст | Pipecat | `updateAssistantMessageContent`, `tts.played` | `adopted` |
| **VC-03** | WebRTC предпочтительнее WebSocket для production realtime-аудио; WebSocket — прототип | Pipecat docs | future native/WebRTC transport | `deferred` |
| **VC-04** | AgentSession + VAD + семантический turn detection + метрики | LiveKit Agents (`agents-js`) | `live-session.ts`, `audio.ts`, metrics | частично `adopted` (v2), turn model `deferred` |
| **VC-05** | `tts.played`/spoken-text bookkeeping и отмена устаревших TTS по generation | LiveKit/Pipecat | live voice v2 | `adopted` |

### 5.3. Ранее зафиксированные рекомендации по эффективности токенов

| ID | Идея | Источник | Куда в Грише | Статус |
|---|---|---|---|---|
| **BH-01** | Stable prompt prefix + append-only history + volatile tail | Breezy/Hermes | `context-builder.ts`, `turn_prompt_contexts` | `adopted` |
| **BH-02** | Стабильные tool packs с execution gate | Breezy/Hermes + наш аудит | `tool-packs.ts`, `worker.ts` | `adopted` |
| **BH-03** | Pruning больших tool-выводов и компакция контекста | Breezy/Hermes | `context-policy.ts`, `worker.ts` | `adopted` |
| **BH-04** | Дешёвая auxiliary-модель для суммаризации/классификации | Breezy/Hermes | `token-efficiency.ts`, routing | частично `adopted` |
| **BH-05** | Метрики cache hit/miss и отчёт по эффективности | Breezy/Hermes | `provider_usage`, `/usage/efficiency` | `adopted` |

---

### 5.4. Goose (рекомендации, которые нужно взять)

| ID | Идея | Источник Goose | Куда в Грише | Польза | Сложность | Риск | Приоритет | Статус |
|---|---|---|---|---|---|---|---|---|
| **GS-01** | Structured compaction summary: схема разделов, lenient parse, lossless fallback, middle-out удаление tool responses, standalone recovery, авто-суммаризация старых tool-выводов | `crates/oi-kit-context-management/src/structured.rs`, `summarize.rs`, `crates/oi-kit-agent/src/compaction/*` | `context-policy`, `context-builder`, token-efficiency, `turn_prompt_contexts` | Высокая: качество длинных диалогов | M | Средний | P1 | `proposed` |
| **GS-02** | Tool deferral: eager core tools + lazy MCP/tool schemas через `enable_tools`, `_meta.ui.visibility` model/app, список always-load | `docs/guides/config-files.md`, `crates/oi-kit-agent/src/tool_visibility.rs` | `tool-packs.ts`, `decision-core`, MCP/CLI tool runtime | Высокая: меньше token/шума, больше кэша | M | Средний | P1 | `proposed` |
| **GS-03** | Recipes: typed parameters, `response.json_schema`, retry/checks/on_failure, sub_recipes, extension allowlist, validation/security warnings, snapshot при расписании | `crates/goose/src/recipe/*`, `scheduler/*`, `docs/guides/recipes/*` | `workflows`, `reminders`, automation-слой, PWA | Высокая: повторяемые сценарии | M | Средний | P1 | `proposed` |
| **GS-04** | Hooks Open Plugins: lifecycle events, regex matcher, timeout, `PreToolUse` allow/block, `tool_call_id`/`policy_evaluated`, `BeforeShellExecution`/`AfterFileEdit` | `crates/goose/src/hooks/*`, `docs/guides/context-engineering/hooks.md` | approvals/security gate, workspace events, plugin layer | Высокая: расширяемая политика/автоматизация | M | Средний/высокий | P1 | `proposed` |
| **GS-05** | Smart permissions: `auto/manual/smart`, per-tool `allow/ask/never`, CLI-provider permission bridge, лимит <25 tools | `docs/guides/managing-tools/*`, `crates/goose/src/permission/*` | approvals/capabilities, PWA settings, CLI tools | Высокая: понятный контроль риска | M | Средний | P1 | `proposed` |
| **GS-06** | Security additions: OSV MAAL check перед `npx/uvx`/install, prompt-injection/command classifier (opt-in), adversary/egress inspector, git command security, subprocess cleanup | `crates/goose/src/security/*`, `crates/oi-kit-agent/src/mcp/malware_check.rs` | `packages/cli-tools`, `packages/core` security, approvals | Высокая: защита установки и exfiltration | M | Средний | P1 | `proposed` |
| **GS-07** | Plugin packaging: manifest = skills+hooks+scripts, git install/update, disable-list, namespaced `plugin:skill`; pin/approval вместо слепого auto-update | `crates/goose/src/plugins/*`, docs plugins | `packages/skills`, PWA skills/import, hooks | Средняя: доставка расширений | M | Средний | P2 | `proposed` |
| **GS-08** | Subagent guardrails: max concurrency 5, per-subagent max turns/timeout, no recursive spawn/schedule edits, extension restriction, live tool visibility, summary, model override | `docs/guides/context-engineering/subagents.mdx`, `crates/oi-kit-agent/src/subagent.rs` | `secretary-core`, turn worker, AI tools | Высокая: безопасная делегация | S-M | Средний | P2 | `proposed` (дополняет OH-06) |
| **GS-09** | Operation/state-machine invariants: ordering operations→inference, `not_applicable/applied/yielded`, cancel finalization, steer queue, unhandled tool recovery, `turn-budget` reminder | `crates/oi-kit-agent/src/machine.rs`, `operation.rs`, `steer.rs`, `max_turns.rs` | turn loop/worker, orchestration | Средняя/высокая: надёжность и предсказуемость | M | Средний | P2 | `proposed` |
| **GS-10** | Hierarchical context hints: `AGENTS.md`/`.goosehints` на старте + вложенные path-hints при первом касании файла; `@file` и приоритет локального над глобальным | `docs/guides/context-engineering/using-goosehints.md`, `crates/goose/src/hints/*` | workspaces/rooms, project rules, skills | Средняя: точный контекст без раздувания | S-M | Низкий | P2 | `proposed` |
| **GS-11** | Persistent instructions (MOIM): критичные guardrails каждый turn с cap, но cache-aware — в stable prefix или короткий volatile tail, без 64KB по умолчанию | `docs/guides/context-engineering/using-persistent-instructions.md` | `context-builder`, room rules, security | Средняя: не забываются правила | S | Средний (кэш/токены) | P2 | `proposed` |
| **GS-12** | Custom agents/taxonomy: Agent (роль/модель), Skill (процедура), Recipe (workflow), Subagent (делегация); переиспользуемые профили с `model` | `docs/guides/context-engineering/custom-agents.md` | room agent profiles, PWA, workflows | Средняя: понятный UX и переиспользование | S | Низкий | P3 | `proposed` |
| **GS-13** | ACP в обе стороны + mutual public-key peer cards/QR: Гриша как ACP server и внешние ACP-агенты; public-key fingerprints для peer/device pairing; Roaming transport — отдельно | `docs/guides/roaming-agents.md`, `crates/goose/src/acp/*`, `crates/goose-roaming` | `packages/acp`, peer-links/device pairing | Средняя/высокая: внешние агенты и устройства | L | Средний/высокий | P2 | `proposed` (дополняет OH-08) |
| **GS-14** | Token/cost telemetry и conformance: OTel `gen_ai.usage.*` + cache read/write, cache TTL policy, model toolcall conformance и MCP conformance CI | `crates/oi-kit-agent/src/inference.rs`, `docs/guides/environment-variables.md`, `.github/workflows` | observability/token-efficiency, CI/evals | Средняя: контроль расходов и регрессий | S | Низкий | P3 | `proposed` |

#### Детальные критерии приёмки по GS-пунктам

- **GS-01:** summary структурирован и пригоден к чтению; при ошибке JSON сохраняется raw fallback; при `ContextLengthExceeded` standalone compaction восстанавливает сессию; старые tool-выводы не раздувают контекст.
- **GS-02:** MCP/редкие tool-схемы не отправляются до `enable_tools`; core tools всегда доступны; model/app visibility соблюдается; tool choice и success rate не падают.
- **GS-03:** рецепт валидируется до запуска; параметры типизированы; response schema проверяется; retry/checks/cleanup работают; расписание хранит snapshot и поддерживает pause/unpause/run-now; security warnings блокируют опасный рецепт.
- **GS-04:** `PreToolUse` может разрешить/заблокировать вызов; матчер/таймаут работают; `tool_call_id` и `policy_evaluated` корректны; хуки не могут обойти approvals/audit; ошибки хуков безопасны.
- **GS-05:** per-tool `allow/ask/never` перекрывает режим; smart-режим не пропускает опасные действия; CLI-provider permission bridge работает; пользователь видит причину запроса.
- **GS-06:** OSV блокирует известный MAL-пакет до install; egress/injection findings попадают в audit и требуют approval/блокировки; git/subprocess cleanup покрыты тестами.
- **GS-07:** плагин ставится/обновляется только с явного разрешения/пина; disable-list соблюдается; skill namespaced; хуки плагина не исполняются без trust.
- **GS-08:** лимит параллельных subagent'ов; timeout/max turns; subagent не может спавнить subagent/менять расписание; extension restriction работает; результат краток и не раздувает родителя.
- **GS-09:** порядок операций не оставляет unanswered tool calls; cancel финализирует очередь; steer применяется только между turn'ами; turn-budget виден модели и корректно останавливает loop.
- **GS-10:** root hints загружаются на старте; nested hints — один раз при первом касании; конфликт локального/глобального решается в пользу локального; контекст не растёт бесконечно.
- **GS-11:** guardrails не забываются в длинном диалоге; размер ограничен; cache hit не падает ниже целевого; нет дублирования с stable prefix.
- **GS-12:** один профиль переиспользуется в комнатах/автоматизациях; роль, инструкции и модель применяются; UI объясняет разницу agent/skill/recipe/subagent.
- **GS-13:** Гриша может выступать ACP server; внешний ACP-агент запускается только после trust/approval; peer pairing требует взаимного принятия ключа/QR и показывает fingerprint; Roaming не включается без флага.
- **GS-14:** usage/cache метрики совместимы с OTel; алерты на падение cache hit; conformance CI ловит поломку tool calls/MCP.

### 5.5. Aider (рекомендации, которые нужно взять)

| ID | Идея | Источник Aider | Куда в Грише | Польза | Сложность | Риск | Приоритет | Статус |
|---|---|---|---|---|---|---|---|---|
| **AI-01** | Workspace/repo map: tree-sitter tags + граф ссылок + PageRank-персонализация + token budget + disk cache + refresh modes | `aider/repomap.py`, `grep_ast`, `networkx` | workspace/host/code tasks, skills/CLI context, новый `workspace-map` | Высокая: модель видит структуру проекта без отправки всех файлов | M | Средний | P2 | `proposed` |
| **AI-02** | Provider cache policy: явные cache breakpoints по provider API, keepalive пинги, расчёт cache-hit/write стоимости, предупреждение streaming+caching | `chat_chunks.py`, `base_coder.py` (`warm_cache`, cost calc), `args.py` | `packages/providers`, token-efficiency, usage ledger | Высокая: стабилизирует cache hit и корректно считает стоимость | S-M | Низкий | P1 | `proposed` |
| **AI-03** | Architect/editor/weak роли: strong-модель планирует, дешёвый editor применяет, weak-модель делает summary/commit messages; отдельный контекст редактора | `architect_coder.py`, `architect_prompts.py`, `models.py` | `packages/providers` routing, turn worker, room/workflow settings | Высокая: качество сложных задач + экономия | M | Средний | P1 | `proposed` (связано с BH/OH condenser) |
| **AI-04** | Edit-format fallback: несколько форматов правок, fuzzy search/replace, reflection-цикл (до N), lint/test feedback с tree-context ошибок | `aider/coders/*`, `search_replace.py`, `linter.py`, `base_coder.py` | workspace/file_editor/apply_patch, code workflows | Высокая: меньше сломанных правок и повторных ошибок | M | Средний | P1 | `proposed` |
| **AI-05** | Git checkpoints/undo: commit перед/после правок, `/diff`, `/undo`, dry-run; auto-commit только по явной политике/approval | `aider/repo.py`, `commands.py` (`undo/diff/git`), `base_coder.py` (`auto_commit`) | workspace/runtime, host tools, approvals | Высокая: безопасный откат действий агента | M | Средний | P2 | `proposed` |
| **AI-06** | Read-only vs writable context: явные read-only/editable файлы, `.aiderignore` для исключений repo map | `commands.py` (`/read-only`), `repo.py` (`.aiderignore`), `repomap.py` | workspace pins, room knowledge, file context | Средняя: меньше случайных правок и лишнего контекста | S | Низкий | P2 | `proposed` |
| **AI-07** | Live benchmark: фиксировать commit SHA, модель, edit/agent-формат, pass_rate, well-formedness, syntax/indentation errors, context exhaustion, cost/time; запуск в Docker; leaderboard/baseline | `benchmark/README.md`, `benchmark/benchmark.py`, `aider/website/_data` | `eval:live`, CI/evals, model routing | Высокая: объективное сравнение качества/цены | M | Средний | P1 | `proposed` |
| **AI-08** | Model metadata/settings: per-model `edit_format`, cache policy, weak/editor/architect aliases, context limits and cache-hit prices; validation | `aider/models.py`, `.aider.model.settings.yml`, `.aider.model.metadata.json` | `packages/providers` model catalog, routing | Средняя: предсказуемый routing и цены | S | Низкий | P3 | `proposed` |
| **AI-09** | Watch-triggered workspace sessions: `AI!`/`AI?`-комментарии и file-change триггеры в dev-режиме (за флагом и approval) | `aider/watch.py`, `--watch-files` | dev/workspace mode, automation-слой | Низкая/средняя: удобно для разработки, не для обычного чата | M | Средний | P3 | `proposed` |
| **AI-10** | URL/page context ingestion: `/web`-паттерн - URL → markdown с source metadata для ответа/исследования | `commands.py` (`cmd_web`), scraper/Playwright | web_fetch/attachments, room research | Низкая/средняя: у нас уже есть web_fetch; нужен безопасный SSRF/redaction/источники | S-M | Средний | P3 | `proposed` |

#### Детальные критерии приёмки по AI-пунктам

- **AI-01:** repo map строится по tree-sitter/графу для разрешённого workspace; бюджет `mapTokens` настраивается; кэш переживает рестарт; при отсутствии файлов в чате карта шире; карта не светит секреты/игнорируемые файлы; refresh не ломает prompt cache.
- **AI-02:** cache control выставляется на стабильные chunks; keepalive не создаёт лишних пользовательских сообщений; usage ledger корректно считает hit/write/miss и стоимость; streaming+caching даёт предупреждение/точную оценку; тесты на DeepSeek/Anthropic-совместимый ответ.
- **AI-03:** architect не редактирует файлы; editor получает только план + нужный контекст; weak модель не вызывается для основного ответа; при отключении фичи поведение прежнее; метрики показывают долю/стоимость ролей; нет утечки системных инструкций между ролями.
- **AI-04:** malformed edit не роняет turn; reflection ограничен лимитом; lint/test ошибки возвращаются с релевантным контекстом; успешная правка не требует ручного вмешательства; reflection не зацикливается и не превышает бюджет.
- **AI-05:** перед изменением можно создать checkpoint; `/undo`/rollback восстанавливает только изменения агента; auto-commit не происходит без разрешённой политики; dry-run ничего не меняет; git-история не засоряется при ошибке.
- **AI-06:** read-only файлы не могут быть изменены file_editor/CLI-tools; `.aiderignore`-аналог исключает файлы из map/контекста; пользователь видит, что editable, а что readonly.
- **AI-07:** benchmark воспроизводим по commit SHA/model/edit-format; результаты содержат pass rate, well-formedness, ошибки формата, context exhaustion, cost/time; запуск в Docker; сравнение baseline/candidate автоматическое.
- **AI-08:** неизвестная модель без metadata не запускается или получает безопасный fallback; aliases/роли проверяются при старте; cost/cache-hit цены не путаются.
- **AI-09:** watch срабатывает только на явные маркеры/изменения в разрешённых путях; без approval не исполняет опасные команды; за флагом и легко отключается.
- **AI-10:** URL проходит SSRF/allowlist/размер/таймаут; результат содержит source URL и timestamp; ошибки scrape не ломают диалог; можно отключить.

### 5.6. Open Interpreter (рекомендации, которые нужно взять)

| ID | Идея | Источник OI | Куда в Грише | Польза | Сложность | Риск | Приоритет | Статус |
|---|---|---|---|---|---|---|---|---|
| **OI-01** | Sandbox policy model + платформенные backend'ы: workspace-write/read-only, network allow/deny, credential protection, violation/integrity reporting; интеграция через внешний sandbox-бинарь/сайдкар без переноса Rust | `codex-rs/sandboxing`, `sandbox_integrity`, `network-proxy`, `exec-server` | `packages/cli-tools`, host/MCP/CLI runtime, deploy | Критично: реальная изоляция вместо host-доступа | L | Средний | P1 | `proposed` (развивает OH-07/GS-sandbox) |
| **OI-02** | Execpolicy DSL: Starlark-совместимые `prefix_rule` (allow/prompt/forbidden), justification, `match`/`not_match` как load-time unit tests, `host_executable` path allowlist, strictest decision, CLI checker | `codex-rs/execpolicy/README.md`, `execpolicy/src/*` | approvals/capabilities, CLI-tools/host command gate, security | Высокая: детерминированная, объяснимая и тестируемая политика команд | M | Средний | P1 | `proposed` (развивает GS-06/AI-04) |
| **OI-03** | Guardian reviewer: ограниченный контекст/evidence, отдельная review session, budget/timeout, shadow/score, auto-approve low-risk с эскалацией; плюс пересечение permission profiles для subagents | `core/src/guardian/*`, `core/src/agent/control/spawn.rs` | approvals, subagent/workspace security, AI tools | Высокая: меньше approval-трений без потери контроля | M-L | Средний/высокий | P2 | `proposed` (включать shadow-mode первым) |
| **OI-04** | Расширенные hooks: PreModelRequest/PostModelRequest, PermissionRequest, Pre/PostCompact, SubagentStart/Stop, Interrupt (+ MCP hooks, environ hooks) | `codex-rs/hooks/src/lib.rs`, `ext/guardian`, plugin hook declarations | hooks/plugins, approvals, compaction, orchestration | Высокая: полный lifecycle policy без правки ядра | M | Средний | P2 | `proposed` (расширяет GS-04) |
| **OI-05** | Persistent Goals: managed document с revision CAS, token budget, goal tools, automatic continuation accounting, no-progress circuit breaker/backoff, native wakes вместо polling | `codex-rs/ext/goal/*` | workflows, rooms, automation, long-running tasks | Высокая: надёжные длинные миссии без бесконечных циклов | M | Средний | P2 | `proposed` (связано с OH-05/CL-01) |
| **OI-06** | Episodic memory pipeline: Phase 1 extraction из rollouts (structured raw_memory/summary, secret redaction, leases/retry/backoff), Phase 2 consolidation с usage/recency rank, git-baseline workspace diff, no-network consolidation agent, citations/usage telemetry, skills generation | `codex-rs/memories/*`, `core/src/memories/*` | memory_items/FTS5, background worker, traces/usage, skills | Высокая: агент реально учится на опыте, а не только на фактах | L | Высокий | P2 | `proposed` (tenant-scoped, opt-in, с budget cap) |
| **OI-07** | Multi-agent roles/graph/message board: TOML agent roles, spawn graph/store, local/remote/MCP board с каналами/тредами/подписками/правами, capacity/residency/eviction, permission intersection | `agent-roles`, `agent-graph-store`, `message-board`, `runtime-agent-instance` | будущие «команды Гриши» в комнатах/автоматизациях | Средняя/высокая: масштабируемая координация агентов | L | Высокий | P3 | `proposed` (после базовых subagent guardrails) |
| **OI-08** | Model harness profiles + provider wire compatibility: per-model prompt/tool/format/reminder/cache profile, provider-specific wire quirks (`prompt_cache_key`, `reasoning_content`, thinking), harness selection + benchmark | `README.md` (`/harness`), `chat-wire-compat`, `provider-catalog` | `packages/providers`, token-efficiency, routing, evals | Высокая: качество и экономия на дешёвых моделях Kimi/DeepSeek/GLM | M | Средний | P1 | `proposed` (сначала проверить актуальные harness-профили в релизе) |
| **OI-09** | Portable skills/AGENTS.md + external-agent migration: `.agents/skills`, `AGENTS.md`, plugin archive verification/materialization, импорт Claude Code/Cursor/Codex конфигов/сессий/скиллов/marketplace | `skills`, `plugin-*`, `external-agent-migration`, `AGENTS.md` docs | `packages/skills`, PWA import/onboarding, plugins | Средняя: onboarding и переносимость, меньше lock-in | M | Средний | P2 | `proposed` (развивает AI-08/GS-05) |
| **OI-10** | Protocol/remote/SDK compatibility: ACP server, Codex exec/SDK compatibility, app-server daemon/remote transport с generated schema, elicitation pause/resume, thread resume | `app-server*`, `exec-server`, `sdk/`, `acp` | API/agent server, CLI/remote workers, IDE integrations | Средняя/высокая: внешние интеграции и удалённое исполнение | L | Средний | P2 | `proposed` (развивает OH-08/GS-13) |
| **OI-11** | QA/computer-use skill: управление web через agent-browser и native apps через trycua для проверки интерфейсов | README QA skill, `agent-browser`, `trycua` | skills/CLI-tools, e2e/dev-режим | Средняя: автоматическая проверка UI/приложений | S-M | Средний/высокий | P3 | `proposed` (только sandboxed/approval-gated) |
| **OI-12** | WebRTC realtime voice transport: WebRTC session/voice call/audio device selection, frame codec, reconnect | `codex-rs/realtime-webrtc/*` | live voice/native transport (VC-03) | Средняя: замена/дополнение WebSocket для голоса | M-L | Средний | P3 | `proposed` (deferred до native/WebRTC этапа) |

#### Детальные критерии приёмки по OI-пунктам

- **OI-01:** sandbox включён по умолчанию для host/CLI/MCP-действий; workspace-write/read-only и network policy реально применяются; credential-файлы недоступны; нарушения пишутся в audit/telemetry; при отсутствии sandbox-бинаря — fail-closed или явный approval, а не тихий host-запуск.
- **OI-02:** policy проходит `match`/`not_match` self-tests; абсолютный путь и basename резолвятся по `host_executable`; strictest decision побеждает; `justification` виден в approval; CLI `check` возвращает JSON; неизвестная команда не auto-approve.
- **OI-03:** guardian получает только bounded evidence и не видит лишних секретов; high/unknown risk никогда не auto-approve; shadow-режим сравнивает решения с человеком; timeout/исчерпание бюджета эскалируют; каждое решение в audit; subagent не может получить больше прав, чем родитель.
- **OI-04:** hooks получают стабильный context/payload; matcher/timeout работают; `PermissionRequest`/`PreToolUse` не обходят capabilities/audit; ошибка hook при `on_failure` не пропускает опасное действие; MCP hooks не исполняются без trust.
- **OI-05:** goal имеет revision/CAS, token budget и прогресс; continuation не запускается при отсутствии прогресса после N попыток; назад/вперёд совместимость; native wake не создаёт busy-loop; goal можно остановить и возобновить.
- **OI-06:** memory pipeline tenant-scoped и opt-in; секреты редактируются до записи; Phase 1 lease/retry/backoff; Phase 2 single-lock и git-baseline diff; consolidation agent без сети/approvals; citations/usage пишутся; старые/неиспользуемые memories не растут бесконечно; ошибки не блокируют старт сессии.
- **OI-07:** роли/графы ограничены capability; message board permissions/каналы/треды работают; дочерние агенты получают пересечённые права; residency/eviction и лимиты не приводят к потере результатов; MCP bridge защищён от произвольного доступа.
- **OI-08:** профиль harness выбирается по модели/провайдеру; wire-расширения не ломают строгие API; один и тот же benchmark прогоняет профили; при недоступном профиле — fallback native; метрики качества/cache/cost по профилю.
- **OI-09:** импорт создаёт обычные skills/AGENTS без исполнения кода; plugin archives проверяются/materialization; конфликты имён разрешаются предсказуемо; миграция обратима/отменяема.
- **OI-10:** external client может подключиться по ACP/Codex-совместимому протоколу; remote exec имеет auth/TLS/allowlist; elicitation pause/resume восстанавливается после reconnect; схемы генерируются и валидируются.
- **OI-11:** computer-use работает только в sandbox/с явным approval; URL/файлы ограничены; действия логируются; без интерактивного доступа к личным окнам без разрешения.
- **OI-12:** WebRTC-сессия проходит handshake/reconnect/audio device tests; работает fallback на WS; нет утечки аудио/файлов; latency не хуже текущего live voice на тестах.

### 5.7. Cline (рекомендации, которые нужно взять)

| ID | Идея | Источник Cline | Куда в Грише | Польза | Сложность | Риск | Приоритет | Статус |
|---|---|---|---|---|---|---|---|---|
| **CL-01** | Plan/Act с разными моделями и `/deep-planning`: Plan read-only, Act с сохранённым контекстом, отдельная модель на планирование, явный UX плана | `docs/core-workflows/plan-and-act.mdx` | turn/agent UX, rooms/workflows, provider routing | Высокая: качество сложных задач + экономия | S-M | Средний | P1 | `proposed` (связано с OH-05/AI-03) |
| **CL-02** | Shadow-git checkpoints: отдельный git-репозиторий, per-session index для untracked, снапшот после tool use, restore files/task/both, compare, restore transactions с rollback, reaper scratch, telemetry без путей | `checkpoint-hooks.ts`, `checkpoint-restore.ts`, `docs/.../checkpoints.mdx` | workspace/runtime/host tools, PWA/API | Высокая: безопасные автономные действия и откат | M | Средний | P1 | `proposed` (развивает AI-05/OH-07) |
| **CL-03** | Hub + durable FIFO run queue: detached local hub (WS/HTTP), backend modes local/hub/remote, per-session queue с immediate ack, admission limit, WAL/busy timeout, restart semantics (`queued` re-admit, `running` interrupted), retention | `hub-run-queue.ts`, `ClineCore`, `apps/cline-hub` | API/worker/оркестрация, PWA/Telegram/automation runs | Высокая: надёжная очередь и общий runtime для клиентов | M | Средний | P1 | `proposed` |
| **CL-04** | File-based automations: Markdown/YAML specs `.cline/cron`/`~/.cline/cron`, trigger schedule/one_off/event, timezone, filters/debounce/cooldown, mode/timeout/maxParallel/tags/tools/model, history/stats, pause/resume/trigger/update/export/import, доставка в чат | `docs/cli/scheduling.mdx`, `schedule-service.ts`, `cron-spec-parser.ts` | workflows/reminders/cron, PWA, connectors | Высокая: автоматизации как продукт | M | Средний | P1 | `proposed` (развивает OH-04/GS-03) |
| **CL-05** | Connectors/adapter registry: Telegram/Slack/Discord/Google Chat/WhatsApp/Linear, thread↔session binding, sender allow/deny hook, schedule delivery; наши безопасные defaults и rooms/approvals | `docs/cli/connectors.mdx`, `apps/cli/src/connectors/*` | channel gateway, PWA/Telegram, automations | Высокая: новые каналы и доставка результатов | M-L | Средний | P2 | `proposed` (не копировать auto-approve default) |
| **CL-06** | Subagents/Agent Teams: task board/mailbox/mission log, coordinator tools, resume across sessions; добавить строгие guardrails (глубина, бюджеты, permission intersection, approval scope, MCP policy) | `docs/features/subagents.mdx`, `docs/cli/agent-teams.mdx`, `session/team/*` | secretary-core/turn worker, future room teams | Средняя/высокая: командная оркестрация | M | Средний | P2 | `proposed` (дополняет OH-06/GS-08/OI-07) |
| **CL-07** | Plugin runtime design: capability manifest (`tools/commands/rules/messageBuilders/providers/automationEvents/hooks`), validate/setup/activate, per-session worker threads + timeout/failure isolation, per-session plugin policy, diagnostics/reload, install pinning | `docs/customization/plugins.mdx`, `docs/sdk/plugins.mdx`, `plugin-runtime.ts` | `packages/skills`, CLI-tools/plugins, PWA plugin management | Высокая: безопаснее и стабильнее расширения | M | Средний/высокий | P1 | `proposed` (worker ≠ security boundary) |
| **CL-08** | Runtime hooks + message builders: `beforeRun/afterRun/beforeModel/afterModel/beforeTool/afterTool/onEvent`, `registerMessageBuilder` для custom compaction/redaction/context shaping, файловые hooks/subprocess | `docs/sdk/plugin-examples.mdx`, `.agents/skills/cline-sdk/references/plugins/REFERENCE.md`, `extensions/context/*` | hooks/compaction/redaction/context pipeline | Высокая: управляемая кастомизация контекста/политик | S-M | Средний | P2 | `proposed` (дополняет GS-04/OI-04) |
| **CL-09** | Agentic compaction + overflow recovery: basic/agentic, budget projection, `previousRequestInputTokens` floor, preserve recent, fold previous summary, file ops extraction, text-only summarizer без provider-tools, forced basic при overflow, image-aware serialization | `extensions/context/compaction.ts`, `agentic-compaction.ts`, `summarize-conversation.ts` | `context-policy`, `context-builder`, token-efficiency | Высокая: надёжность длинных сессий | M | Средний | P1 | `proposed` (развивает GS-01/AI-04) |
| **CL-10** | Skills/rules progressive disclosure budgets: metadata ~100 токенов/body <5k/resources on demand, slash triggers, enable/disable, conditional rules по файлам/папкам | `docs/customization/skills.mdx`, `docs/customization/cline-rules.mdx` | `packages/skills`, PWA/rooms rules | Средняя/высокая: меньше контекста, точнее триггеры | S | Низкий | P2 | `proposed` (развивает GS-02/AI-06) |
| **CL-11** | Worktree-per-task Kanban: отдельный git worktree+terminal на задачу, параллельные агенты, зависимости, inline diff comments, auto-commit/PR, sidebar orchestration | `docs/usage/kanban.mdx` | future workspace/room task board/automation | Средняя: параллельные задачи без конфликтов | M | Средний | P3 | `proposed` |
| **CL-12** | SDK layering/eval patterns: stateless `Agent` vs full `ClineCore`, typed event layers, OTel/usage, `evals/` cline-bench/tool-precision/smoke | `docs/sdk/*`, `sdk/packages/agents`, `evals/README.md`, `evals/ARCHITECTURE.md` | agent runtime APIs, evals/CI, traces | Средняя: чище API и измеримее качество | S-M | Низкий | P3 | `proposed` |

#### Детальные критерии приёмки по CL-пунктам

- **CL-01:** Plan mode физически не может менять файлы/запускать изменяющие команды; контекст плана переносится в Act; Plan/Act могут использовать разные модели; `/deep-planning` создаёт артефакт плана; есть кнопка/подтверждение перехода; отключение возвращает прежнее поведение.
- **CL-02:** checkpoint создаётся после каждого изменяющего tool use/хода; не трогает пользовательский git; включает untracked; restore files/task/both работает; compare показывает diff; транзакция restore откатывается при ошибке; scratch чистится; телеметрия без путей/содержимого; большие репозитории не деградируют сверх лимита.
- **CL-03:** run принимается немедленно и получает runId/queuePosition; per-session лимит и retryable отказ; WAL/retention работают; после рестарта queued переадмитируется, running помечается interrupted; один run за раз на сессию; события/abort/stop корректны; hub не обязателен для local mode.
- **CL-04:** спеки `.cron.md`/`.event.md`/one_off парсятся с ошибками per-file, не роняя остальные; cron/timezone/фильтры/debounce/cooldown/maxParallel/timeout работают; история/статистика/cost/tokens сохраняются; pause/resume/trigger/export/import; доставка в чат идёт в нужный thread; небезопасный default mode требует явного подтверждения/политики.
- **CL-05:** connector adapter не обходит наши auth/tenant/approvals; без allowlist sender отклоняется по умолчанию; thread↔session/room binding устойчив к рестарту; доставка schedule привязана к проверенному чату; секреты/webhook подписи проверяются; отключение connector'а не ломает остальные.
- **CL-06:** subagent/team не может превысить depth/concurrency/budget; права только сужаются; approval на spawn не даёт blanket-разрешение на всё; MCP/CLI доступ контролируется; task board/mailbox/mission log персистентны и восстанавливаются; team не запускается в yolo/без политики.
- **CL-07:** плагин не может зарегистрировать capability без manifest; worker timeout/failure не роняет хост; failed plugin отключается и виден в диагностике; policy per-session соблюдается; install фиксирует source/ref/hash; worker не считается security boundary и опасные плагины требуют trust/approval/sandbox.
- **CL-08:** hooks вызываются в правильных точках, умеют блокировать/заменять результат; `beforeModel`/messageBuilder не обходят safety/redaction; ошибки/timeout хуков безопасны; hooks не отключают approvals/audit; внешние subprocess hooks запускаются только из доверенных путей.
- **CL-09:** overflow recovery всегда срабатывает детерминированным basic без нового LLM-вызова; оценка учитывает предыдущий provider input tokens; summary не теряет file ops/next steps; суммаризатор не использует provider-tools; при отказе суммаризации остаётся валидный fallback; image placeholders не выдумывают содержимое.
- **CL-10:** metadata skills остаётся в бюджете; тело грузится только по триггеру/slash; resources не попадают в контекст до запроса; conditional rules применяются по пути/папке; precedence глобальный/проектный задокументирован и протестирован.
- **CL-11:** каждая Kanban-задача получает отдельный worktree; зависимости не стартуют раньше; diff-комменты передаются агенту; auto-commit/PR только по настройке; очистка worktree безопасна; агенты не видят чужие незакоммиченные изменения.
- **CL-12:** `Agent` остаётся stateless и браузерно-совместимым; `ClineCore`-подобный слой добавляет сессии/политики без дублирования логики; события типизированы и стабильны; OTel/usage покрывают turn/tool/cost/cache; evals воспроизводимы по commit/model.

## 6. Rejection log (что сознательно не берём у конкурентов)

| ID | Что не берём | Причина |
|---|---|---|
| **OH-R01** | Замена PWA Гриши на Agent Canvas/React | Теряем Telegram/голос/комнаты/финансы/офлайн и продуктовую идентичность; огромная миграция |
| **OH-R02** | Python SDK/Agent Server как основной runtime Гриши | Лишний стек и вес (Python/uv/Node 24/Docker); наш Node/TS + SQLite проще и уже работает |
| **OH-R03** | Host-mode без sandbox по умолчанию | Полный доступ к ФС/сети хоста; для нашего продукта недопустимо |
| **OH-R04** | Один общий API key/backend + firewall как auth-модель | У нас есть multi-tenant, RBAC, capabilities, approvals, audit |
| **OH-R05** | `MEMORY.md` как основная память | Не подходит для multi-user/rooms/tenant; оставляем SQLite-память, файлы — только как экспорт/импорт |
| **OH-R06** | 500 итераций/planning/subagents без бюджетов | Прямой риск роста расходов; берём только с `max_budget_per_run`/лимитами |
| **OH-R07** | Полный automation-сервис и Electron/React-обвязка | Слишком тяжело; берём модель и паттерны |
| **OH-R08** | Копирование кода без адаптации | Python/React-код не ляжет в TS/Node-архитектуру; переносим идеи/контракты с атрибуцией |
| **GS-R01** | Замена Гриши на Goose/Desktop или Rust-рантайм | Потеряем PWA/Telegram/комнаты/финансы/мультитенантность; лишний тяжёлый стек |
| **GS-R02** | Default autonomous mode без approvals | Неприемлемо для персонального секретаря с доступом к ФС/секретам |
| **GS-R03** | Безусловный auto-update плагинов/хуков | Supply-chain риск: плагин содержит исполняемые shell-хуки; только trust/approval/пин |
| **GS-R04** | 64KB persistent instructions каждый turn по умолчанию | Ломает prompt cache и жжёт токены; только короткие критичные guardrails cache-aware |
| **GS-R05** | Файловая конфигурация/сессии `~/.config/goose` как основное хранилище | Нам нужна SQLite-модель tenant/user/rooms/audit |
| **GS-R06** | `max_turns` как замена бюджету денег/токенов | Ограничивает шаги, но не стоимость; нужен отдельный hard budget |
| **GS-R07** | Telegram gateway/mobile tunnel как parity-функция | Telegram gateway experimental, mobile tunnel удалён; наш Telegram-канал сильнее |
| **GS-R08** | Local inference/Whisper/WASM-Rust в ядро Гриши | Не тянем Rust/ML-стек; при необходимости — отдельный сервис/провайдер |
| **GS-R09** | Копирование `oi-kit` state machine целиком | Rust/WASM-архитектура не ляжет в TS; берём контракты операций и guardrails |
| **AI-R01** | Замена/встраивание Python-CLI Aider в ядро Гриши | Aider - single-user pair programmer; нам нужны Node/TS, комнаты, каналы, multi-tenant |
| **AI-R02** | Auto-commit/lint/test без approvals | Может менять git/запускать команды неожиданно; только policy/approval/dry-run |
| **AI-R03** | Использование Aider как замены sandbox/approval-контура | У Aider нет sandbox/security analyzers/audit; Docker только в benchmark |
| **AI-R04** | Замена нашего compaction на простой ChatSummary | Aider-суммаризация без structured/lossless/tool pruning слабее Goose/нашего контура |
| **AI-R05** | Копирование edit-форматов 1:1 без интеграции с tools/approval | Наши file_editor/CLI-tools должны сохранять capabilities, audit и проверки |
| **OI-R01** | Перенос Rust/Codex-форка (131 crate) как ядра Гриши | Несовместимо с Node/TS/SQLite-стеком; огромная стоимость сборки и rebase с upstream |
| **OI-R02** | Автоматическая memory-консолидация без tenant-scope/бюджета/секрет-редакции | Фоновые LLM-вызовы и смешивание данных между пользователями/комнатами недопустимы |
| **OI-R03** | Guardian auto-approve для HIGH/UNKNOWN без shadow/audit/эскалации | Модель не должна единолично разрешать опасные действия; только ограниченный low-risk + audit |
| **OI-R04** | Тяжёлый multi-agent graph/message board/residency сейчас | Нет продуктовой необходимости; сначала базовые subagent guardrails и бюджеты |
| **OI-R05** | Доверять `/harness`-профилям только по README без проверки релиза | В исходниковом срезе видны wire-адаптеры, но полный набор профилей нужно проверить на конкретной версии |
| **CL-R01** | Замена Гриши на Cline/монорепо/IDE-продукт | Потеряем PWA/Telegram/комнаты/голос/финансы и получим тяжёлую многоповерхностную поддержку |
| **CL-R02** | Model-driven `requires_approval`, YOLO и scheduled default yolo | Модель/расписание не должны сами разрешать опасные команды; нужны детерминированная политика и approvals |
| **CL-R03** | Connectors с auto-approve без allowlist | Открытый бот/канал получает выполнение на хосте; у нас sender-policy и approvals по умолчанию |
| **CL-R04** | Blanket approval subagent + рекурсивный spawn без guardrails | Дочерний агент не должен получать больше прав/бюджета, чем родитель; нужны depth/limit/intersection |
| **CL-R05** | Memory Bank как основная память | Ручные markdown-файлы не заменяют SQLite facts/FTS/rooms/citations; только экспортируемый слой |
| **CL-R06** | Plugin worker threads как security boundary | Worker даёт crash isolation, но разделяет env/native/memory; для безопасности нужен sandbox/trust/approval |
| **CL-R07** | Hub dashboard с общим ROOM_SECRET как production admin | Не multi-tenant auth; наш API/tenant/RBAC/audit должны оставаться единственным контуром доступа |

---

## 7. Шаблон карточки для следующего конкурента

```markdown
## Карточка конкурента: <Название>

### Паспорт
| Поле | Значение |
|---|---|
| Репозиторий | <url>, лицензия |
| Язык/стек | ... |
| Что это | ... |
| Как запускается | ... |
| Ключевые модули | ... |

### Скоринг
| Измерение | Балл | Комментарий |
|---|---:|---|
| P1–P8 | ... | ... |

### Что лучше
1. ...

### Что хуже / не подходит
1. ...

### Adoption backlog
| ID | Идея | Источник | Куда | Польза | Сложность | Риск | Приоритет | Статус |
|---|---|---|---|---|---|---|---|---|

### Rejection log
| ID | Что не берём | Причина |
|---|---|---|
```

---

## 8. Текущий порядок работ по adoption backlog

1. **OH-01** — event replay cursor (P1, M): сначала закрыть надёжность reconnect PWA/комнат/голоса.
2. **OH-02** — progressive-disclosure skills + triggers + deny-list (P1, M): прямой эффект на токены/качество.
3. **OH-03** — security analyzers для shell/CLI/host (P1, M): до расширения host-инструментов.
4. **OH-04** — automations event/webhooks/budgets/history (P1, M-L): продуктовая ценность.
5. **OH-09** — condenser improvements (P2, S-M): продолжить token-efficiency без ломки памяти.
6. **OH-05 / OH-06** — planning mode + child conversations/subagents (P2, M): качество сложных задач при контроле бюджета.
7. **OH-07** — workspace/runtime/sandbox (P2, L): отдельная инфраструктурная волна.
8. **OH-08** — ACP (P2, L): опциональный внешний агентный backend после sandbox/approvals.
9. **OH-10 / OH-11** — UI task tracker/usage и verification/testing matrix (P3, S-M).

После разбора Goose добавляются:
- **P1:** GS-01 (structured compaction), GS-02 (tool deferral), GS-03 (recipes), GS-04 (hooks), GS-05 (smart permissions), GS-06 (OSV/security inspectors);
- **P2:** GS-07 (plugins), GS-08 (subagent guardrails), GS-09 (operation invariants), GS-10 (hierarchical hints), GS-11 (persistent guardrails), GS-13 (ACP server/roaming);
- **P3:** GS-12 (custom agents taxonomy), GS-14 (telemetry/conformance).

После разбора Aider добавляются:
- **P1:** AI-02 (provider cache policy/keepalive/cost), AI-03 (architect/editor/weak roles), AI-04 (edit-format fallback + lint/test reflection), AI-07 (live benchmark methodology);
- **P2:** AI-01 (workspace repo map), AI-05 (git checkpoints/undo), AI-06 (read-only/writable context);
- **P3:** AI-08 (model metadata/settings), AI-09 (watch-triggered dev sessions), AI-10 (safe URL/page context).

После разбора Open Interpreter добавляются:
- **P1:** OI-01 (sandbox policy/backends), OI-02 (execpolicy DSL), OI-08 (model harness profiles + wire compat);
- **P2:** OI-03 (guardian reviewer + permission intersection), OI-04 (расширенные hooks), OI-05 (persistent Goals), OI-06 (episodic memory pipeline), OI-09 (portable skills/AGENTS.md + migration), OI-10 (app-server/ACP/SDK/remote);
- **P3:** OI-07 (agent roles/graph/message board), OI-11 (QA/computer-use), OI-12 (WebRTC voice transport).

После разбора Cline добавляются:
- **P1:** CL-01 (Plan/Act + разные модели), CL-02 (shadow-git checkpoints), CL-03 (hub + durable run queue), CL-04 (file-based automations), CL-07 (plugin isolation/capability/policy), CL-09 (agentic compaction + overflow recovery);
- **P2:** CL-05 (connectors/thread bindings), CL-06 (subagents/teams guardrails), CL-08 (runtime hooks/message builders), CL-10 (skills/rules budgets);
- **P3:** CL-11 (worktree-per-task Kanban), CL-12 (SDK layering/evals).

Каждый пункт после реализации: `status -> adopted`, ссылка на коммит, тесты, запись в `docs/` при изменении пользовательского поведения.


---

## 9. V5: adoption-решения G5-01…G5-34 (2026-12-30)

Все 34 задачи плана `PLAN-GRIHA-V5-AUDITED` реализованы и приняты (статус `adopted`, `DONE` в матрице). Задачи: память (директивы/supersede, trust/provenance, ревизии и restore, dream, источники), автоматизации (delivery quiet/on_condition, isolated-контекст, deep-links, CLI trigger, управление из чата, takeover), безопасность (permission modes, approval authority, exec policy, pairing, threat model/runbook, doctor), UX диалога (fork/temporary, bulk-архив, очередь collect/followup/send-now, progress card, @-упоминания и контекстные режимы, citations, share snapshot, run-detail), retrieval/персоны/программы (reranker, каталог персон, фильтры источников, каталог скиллов, event-intents, standing orders).

| ID | Идея | Источник | Статус | Реализация / ссылки |
|---|---|---|---|---|
| G5-00 | Baseline + реестр adoption + manual checks | process | adopted | PLAN-GRIHA-V5-AUDITED/*, waves/W0-REPORT.md |
| G5-01 | V5 задача G5-01 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-02 | V5 задача G5-02 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-03 | V5 задача G5-03 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-04 | V5 задача G5-04 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-05 | V5 задача G5-05 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-06 | V5 задача G5-06 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-07 | V5 задача G5-07 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-08 | V5 задача G5-08 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-09 | V5 задача G5-09 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-10 | V5 задача G5-10 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-11 | V5 задача G5-11 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-12 | V5 задача G5-12 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-13 | V5 задача G5-13 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-14 | V5 задача G5-14 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-15 | V5 задача G5-15 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-16 | V5 задача G5-16 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-17 | V5 задача G5-17 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-18 | V5 задача G5-18 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-19 | V5 задача G5-19 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-20 | V5 задача G5-20 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-21 | V5 задача G5-21 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-22 | V5 задача G5-22 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-23 | V5 задача G5-23 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-24 | V5 задача G5-24 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-25 | V5 задача G5-25 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-26 | V5 задача G5-26 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-27 | V5 задача G5-27 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-28 | V5 задача G5-28 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-29 | V5 задача G5-29 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-30 | V5 задача G5-30 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-31 | V5 задача G5-31 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-32 | V5 задача G5-32 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-33 | V5 задача G5-33 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |
| G5-34 | V5 задача G5-34 | OpenClaw/nanobot/Khoj (см. матрицу) | adopted | PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv; tests по матрице; commit 2f4ab17 (см. `git show 2f4ab17`) |

Полный отчёт о проверке и известных ограничениях: [PLAN-GRIHA-V5-AUDITED/QA-REPORT.md](../PLAN-GRIHA-V5-AUDITED/QA-REPORT.md). Отклонения от файловых allowlist и незакрытые UI-наблюдения перечислены там же и в `waves/W*-REPORT.md`.

---

## 10. Календарь и задачи v2: заимствования из обзора таск-менеджеров (2027-01-02)

Обзор 22 похожих продуктов: [COMPETITOR-CALENDAR-TASKS.md](COMPETITOR-CALENDAR-TASKS.md). План внедрения и разграничение объёмов: [CALENDAR-TASKS-V2-PLAN.md](CALENDAR-TASKS-V2-PLAN.md). Статусы: `accepted` — входит в v2 (уже в SPEC или в поправках плана §4–§13); `deferred` — v2.1 (план §18); `proposed` — бэклог (план §19); `rejected` — не берём (план §20).

| ID | Практика | Кто так делает | Статус | Куда |
|---|---|---|---|---|
| CT-01 | Просрочка отдельным фильтром | Todoist, TickTick, Things | accepted | SPEC §4.1 (`?overdue`), план §7.2 |
| CT-02 | Кнопки «Готово» / «+15 минут» в уведомлении | Todoist, TickTick, Apple Reminders | accepted | план §10 (Telegram `reply_markup`, PWA actions) |
| CT-03 | Утренняя сводка дня | Sunsama, Akiflow, Motion | accepted | SPEC §4.5/§5.6, план §11 |
| CT-04 | Тихие часы | Google Calendar, Reclaim, Todoist | accepted | SPEC §4.5/§5.5, план §9.4 |
| CT-05 | Повтор одного напоминания, если не сделано | Todoist, TickTick | accepted | SPEC §5.5, план §9.3 |
| CT-06 | Задачи комнаты видны всем участникам, комнатные права | Asana, Trello, Vikunja | accepted | SPEC §3, план §5 |
| CT-07 | Фильтр «Сегодня» | Apple Reminders, Microsoft To Do, Sunsama | deferred | план §18 V1 |
| CT-08 | Напоминание по умолчанию до срока | Google Calendar | deferred | план §18 V2 |
| CT-09 | Кнопки-ссылки в сводке | Sunsama | deferred | план §18 V3 |
| CT-10 | Напоминание к событию | Google Calendar, Apple Reminders | deferred | план §18 V4 |
| CT-11 | Повторяющиеся события | Google Calendar, Outlook | deferred | план §18 V5 |
| CT-12 | «Дата делать» отдельно от срока | Motion, Things 3 | proposed | план §19.1 |
| CT-13 | Автотайм-блокинг / командный планировщик | Motion, Reclaim, OpenProject | proposed | план §19.2–19.3 |
| CT-14 | Подзадачи, наблюдатели, привычки, карма, автоназначение ИИ, гео-напоминания, гантт | Asana, ClickUp, TickTick, Todoist, Motion | rejected | план §20 |
