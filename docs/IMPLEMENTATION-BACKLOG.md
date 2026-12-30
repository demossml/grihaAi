# Итоговый функционал для внедрения в Гришу

> **Основание:** [docs/ADOPTION-ALGORITHM.md](ADOPTION-ALGORITHM.md) (алгоритм, реестр и 5-круговой аудит) и [docs/COMPETITOR-ADOPTION.md](COMPETITOR-ADOPTION.md) (разборы конкурентов).
> **Детальный мастер-план (типы, таблицы, API, тесты, аудит):** [docs/MASTER-IMPLEMENTATION-PLAN.md](MASTER-IMPLEMENTATION-PLAN.md).
> **Дата:** 2026-12-25.
> **Результат алгоритма:** 69 исходных рекомендаций -> 29 unified-семейств -> 230 SP -> 8 волн по 40 SP.
> **Статус:** план внедрения; код по этому документу ещё не менялся.

---

## 1. Что вошло в итоговый scope

| Волна | SP | U-семейства | Главная цель |
|---|---:|---|---|
| **W1** | 39 | U03, U04, U10 | Security/sandbox foundation + execpolicy + cache/cost telemetry |
| **W2** | 40 | U08, U01, U12, U15, U23 | Recovery, event replay, skills, planning, live evals |
| **W3** | 40 | U09, U27, U02, U11, U13 | Context compaction, edit reflection, durable queue, tool deferral, repo map |
| **W4** | 37 | U14, U06, U19, U17 | Model roles, hooks, automations, persistent Goals |
| **W5** | 39 | U24, U21, U07, U05 | UI/usage, voice upgrades, plugin isolation, guardian permissions |
| **W6** | 39 | U28, U22, U16 | Safe URL, ACP/SDK/remote, subagents/teams |
| **W7** | 34 | U20, U18 | Connectors, episodic memory pipeline |
| **W8** | 21 | U25, U29, U26 | Worktree Kanban, watch sessions, QA computer-use |

**Уже частично внедрено ранее и не переделывается с нуля:** BH-01..05 (token efficiency) и VC-01..05 (live voice v2). В U09/U10/U11/U21 входит только residual-функционал.

**Прогноз по алгоритму:**
- W1: качество +4.0–5.2%, стоимость -12.4–17.0%, риск опасных host/CLI-действий -62.2–71.8%, скорость/восстановление +18.1–23.7%.
- W1-W3: качество +11.8–11.9%, стоимость -28.1–29.2%, риск -66.0–72.8%, скорость +35% (потолок).
- Все 29: качество до +12%, стоимость до -30%, риск до -74%, скорость до +35%; дальнейший эффект - новые продукты, дифференциация и future option value.
- Прогнозы являются prior'ами: перед W1 нужен Stage 0 baseline по фактическим `task success`, `cache hit`, `cost/turn`, `p95 latency`, `approval time`, `recovery time`, `incident/security`.

**Общие правила выпуска каждой волны:**
- feature flag на каждый U-пункт; rollback без миграционных потерь;
- unit + integration + security + e2e/benchmark тесты;
- tenant/user/room scope и audit для любых новых данных/действий;
- обновление `docs/` и `deploy/griha-ai.env.example`;
- замер KPI до/после; при регрессе качества >3-5 п.п. или отклонении прогноза >30% - stop/rollback/пересчёт.

---

## 2. W1 — Security foundation (39 SP)

**Состав:** U03 (21), U04 (13), U10 (5).
**Gate:** G1 (sandbox), G2 (execpolicy), G4 (baseline/telemetry). Без W1 нельзя включать новое автономное host/CLI/plugin исполнение.

### U03 — Native sandbox + runtime isolation (21 SP, P=3.19, gate G1)
- **Источники:** OH-07, OI-01.
- **Функционал:**
  - единая модель `Sandbox/Runtime` для host/CLI/MCP-инструментов: `read_only`, `workspace_write`, `network_deny/allowlist`, `credential_paths_deny`, `resource_limits` (CPU/RAM/время/размер файлов);
  - жизненный цикл runtime: create/use/release, привязка к conversation/room, запрет утечки между tenant'ами;
  - платформенные backend'ы через внешний sandbox-бинарь/сайдкар: Linux bwrap/runsc/контейнер, macOS Seatbelt, Windows Sandbox/AppContainer; без переноса Rust-кода Open Interpreter;
  - события violation/integrity и audit для попыток выхода из workspace, сети, чтения credential-файлов;
  - host-режим без sandbox остаётся только явным fallback с предупреждением и ограничением для owner'а.
- **Где:** `packages/cli-tools`, host/MCP runtime в `apps/api`, `deploy/`, `docs/CLI-TOOLS.md`, `docs/SECURITY.md`.
- **Зависимости:** нет; это gate для U05/U07/U16/U22.
- **Acceptance / tests:** запись вне workspace запрещена; сеть по умолчанию запрещена; read-only не мутирует ФС; лимит времени убивает процесс; credential paths deny; violation попадает в audit; sandbox не ломает разрешённые CLI-tools; тесты на Linux/macOS/Windows-путях и fallback; kill switch.
- **Прогноз:** риск опасных действий -40–75% (центр -60%); стоимость/ресурсы -2–8%; скорость +3–13%.

### U04 — Deterministic execpolicy + security analyzers (13 SP, P=5.17, gate G2)
- **Источники:** OH-03, OI-02, GS-06.
- **Функционал:**
  - policy DSL/JSON для команд: `prefix_rule` / allow / prompt / forbidden, justification, `match`/`not_match` load-time tests, `host_executable` allowlist, strictest decision wins;
  - детерминированные проверки shell/action: `rm -rf`, `curl|sh`, `wget|sh`, `dd of=/dev`, `mkfs`, `eval/exec`, запись в системные пути, fetch->exec, опасные package install;
  - отдельное сканирование executable args и reasoning/контента; policy rails для fetch+execute;
  - CLI checker для политик и negative-test suite; интеграция в approvals/capabilities и CLI-tools executor;
  - HIGH/UNKNOWN -> prompt/approval; forbidden -> отказ с объяснением и предложенной альтернативой.
- **Где:** `packages/cli-tools`, `apps/api` approvals/capabilities/security, `packages/secretary-core` (типы/политики), `apps/secretary` (сообщения approval), `docs/SECURITY.md`.
- **Зависимости:** U03 для автономного исполнения; U04 можно разрабатывать параллельно с U03.
- **Acceptance / tests:** набор опасных/безопасных команд проходит ожидаемо; `match/not_match` валидируются при загрузке; strictest rule; попытка `curl|sh` требует approval/forbidden; audit содержит policy reason; старые approvals и capability allowlist не ослаблены.
- **Прогноз:** риск host/CLI-действий -25–55% (центр -40%); approval friction/скорость +6–20%; качество +1–3%.

### U10 — Provider prompt-cache policy + usage/cost telemetry (5 SP, P=4.87, partially adopted)
- **Источники:** AI-02, GS-14, BH-01, BH-05.
- **Функционал (residual):**
  - явный `PromptCachePolicy` для провайдеров: cache breakpoint/`cache_control`, TTL, cache keepalive/warming для долгих сессий, запрет случайного изменения cacheable-префикса;
  - точный учёт `cache_read/cache_write/cache_miss`, стоимости с учётом hit/write цен; warning, если streaming/кэширование делает оценку неточной;
  - единый usage-отчёт по turn/room/model: cache hit rate, uncached input, retries, tool bytes, стоимость;
  - алерты/порог на падение cache hit; экспорт в observability/PWA usage.
- **Где:** `apps/api/src/app/turns/token-efficiency.ts`, `provider-call.ts`, `packages/providers/src`, `apps/api/src/routes/app` (usage), `apps/secretary` usage UI, `docs/TOKEN-EFFICIENCY.md`.
- **Зависимости:** U03/U04 не требуются, но W1 baseline/telemetry gate.
- **Acceptance / tests:** два последовательных turn с разной memory/summary имеют одинаковый cacheable prefix; cache-метрики совпадают с ответом провайдера; стоимость hit/write считается корректно; baseline-отчёт формируется; есть rollback флага.
- **Прогноз:** стоимость -5–14% (центр -10%); качество +1–3%; скорость +3–10%.

---

## 3. W2 — Recovery, replay, skills, planning, evals (40 SP)

**Состав:** U08 (8), U01 (8), U12 (8), U15 (8), U23 (8).
**Gate:** W1 завершён; U23 даёт baseline/verification-контур для следующих волн.

### U08 — Shadow-git checkpoints + restore (8 SP, P=5.06)
- **Источники:** AI-05, CL-02.
- **Функционал:** отдельный shadow-git репозиторий для рабочего workspace; per-session index для untracked-файлов; снимок после каждого изменяющего tool/шага; restore `files`, `task`, `files+task`; compare/diff; транзакционное восстановление (private refs/stash), reaper старых scratch-директорий; телеметрия результата/времени без путей; интеграция с approval/audit.
- **Где:** новый workspace/checkpoint модуль (`packages/workspace` или `apps/api/src/app/workspace`), host/CLI-tools/worker, `docs/CLI-TOOLS.md`.
- **Зависимости:** U03/U04 для безопасного workspace.
- **Acceptance:** untracked-файлы восстанавливаются; пользовательские git-изменения не ломаются; restore транзакционен; audit без утечки путей; тест на прерывание/повтор; rollback flag.
- **Прогноз:** скорость восстановления +23–45%; качество +2–4%; риск потери данных -10%.

### U01 — Event replay + session invariants (8 SP, P=4.71)
- **Источники:** OH-01, GS-09.
- **Функционал:** durable `seq` для событий turn'а/комнаты/голоса; reconnect с последнего непрерывного seq; дедупликация replay; разделение durable vs transient progress; единая операционная последовательность (audio/model/tool/cancel) без гонок; отдельный planning/aux event channel при необходимости.
- **Где:** `packages/client-runtime`, sync/SSE/WS API, `apps/secretary` (PWA/комнаты/голос), turn event store.
- **Зависимости:** нет; желательно после U02? U02 — W3, поэтому U01 реализует базовый seq/cursor; U02 добавит durable queue/hub.
- **Acceptance:** reconnect не теряет и не дублирует события; повторный replay идемпотентен; page visibility reconnect; события cancel/stop упорядочены; e2e/WS-тесты.
- **Прогноз:** скорость/надёжность +13–39%; качество +1–2%.

### U12 — Progressive skills + triggers/hints/rules (8 SP, P=4.65)
- **Источники:** OH-02, GS-10, GS-11, CL-10.
- **Функционал:** в промпт - только каталог навыков `name/description/location/triggers`; тело skill загружается по требованию/триггеру; keyword/task/path-триггеры; ресурсы `scripts/references/assets`; `.agents/skills`/AGENTS.md-совместимость; hierarchical hints для workspace/rooms; единый deny-list/disabled_skills поверх всех источников; бюджет metadata/тела и предупреждение при превышении; cache-aware размещение правил.
- **Где:** `packages/skills`, `apps/api/src/app/turns/context-builder.ts`, `apps/secretary` skills/rooms UI.
- **Зависимости:** U10 (cache layout/telemetry), U23 (evals).
- **Acceptance:** metadata в бюджете; тело не попадает в промпт до триггера; trigger по keyword/task/path; disabled_skills работает; приоритет источников задокументирован и протестирован; рост cache hit/снижение токенов измеримы.
- **Прогноз:** стоимость -5–14%; качество +2–6%; риск -4–12%.

### U15 — Planning/Plan-Act + custom agents (8 SP, P=4.55)
- **Источники:** OH-05, CL-01, GS-12.
- **Функционал:** режим Plan (read-only исследование/план) и Act (исполнение) с сохранением контекста; разные модели/effort для Plan/Act; план как артефакт/структура шагов; подтверждение плана владельцем для длинных/опасных задач; reusable custom agents (роль, инструкции, модель, допустимые tools) поверх room/space профилей.
- **Где:** turn worker/context-builder, PWA composer/thread, Telegram command/flow, `packages/secretary-core` (профили), `docs/ORCHESTRATION.md`.
- **Зависимости:** U01 (event/plan state), U10 (routing/cache).
- **Acceptance:** Plan не мутирует файлы/не запускает изменяющие команды; Act следует плану/обновляет прогресс; план сохраняется/восстанавливается; custom agent не расширяет capabilities; e2e Plan->Act.
- **Прогноз:** качество сложных задач +4–11%; скорость +10–23%; стоимость +2–6%.

### U23 — Live benchmarks + verification/evidence matrix (8 SP, P=4.52)
- **Источники:** AI-07, OH-11.
- **Функционал:** воспроизводимый benchmark по commit SHA/model/edit-format; наборы задач (reasoning, Russian tone/wit, instructions, tools, rooms, memory, safety); метрики pass rate, task success, well-formedness, syntax/indentation errors, context exhaustion, cost/time/latency; blind pairwise/LLM-judge/human rubric; mock/live/docker-режимы; evidence-артефакты и testing matrix; baseline/candidate отчёт.
- **Где:** `evals/`, `scripts/`, `docs/` (quality benchmark), CI gates.
- **Зависимости:** U10 (usage/cost), W1 baseline.
- **Acceptance:** один прогон воспроизводит отчёт по commit/model; baseline/candidate сравнение автоматическое; quality gates и worst cases; регресс >3-5 п.п. блокирует rollout.
- **Прогноз:** качество/release +2–7%; скорость/verification +10–29%; риск регресса -6–10%.

---

## 4. W3 — Context, edit loop, durable queue, tools (40 SP)

**Состав:** U09 (8), U27 (8), U02 (8), U11 (8), U13 (8).

### U09 — Structured/agentic compaction + overflow recovery (8 SP, P=4.50, partially adopted)
- **Источники:** OH-09, GS-01, CL-09, BH-03.
- **Функционал (residual):** structured summary schema (`user_intent`, files, errors/fixes, pending tasks, current work, next step); lenient parse + lossless fallback; in-band/standalone compaction; recovery при `ContextLengthExceeded`; middle-out удаление tool responses; авто-суммаризация старых tool-выводов; prior summary folding; budget projection; summarizer без tools, image-aware placeholders; граница компакции как событие.
- **Где:** `apps/api/src/app/turns/context-builder.ts`, `packages/secretary-core/src/context-policy.ts`, `token-efficiency.ts`, `evals`.
- **Зависимости:** U10 (usage), U23 (evals); U12 (context layout).
- **Acceptance:** overflow не роняет turn; суммаризация сохраняет ключевые факты/задачи; tool responses не дублируются; после compaction кэш-префикс стабилен; тесты на длинный диалог/изображения/ошибки суммаризатора.
- **Прогноз:** стоимость -6–16%; качество +2–6%; скорость +3–10%.

### U27 — Edit-format reflection + lint/test feedback (8 SP, P=4.23)
- **Источники:** AI-04.
- **Функционал:** выбор edit-формата под модель/инструмент; fallback форматов при malformed edit; reflection/retry при ошибках применения; авто-lint и авто-test после изменений с передачей ошибок обратно в контекст; лимит попыток и бюджет; результаты/ошибки в observation/audit.
- **Где:** file/host tools, `apps/api/src/app/turns/worker.ts`, workspace/checkpoints, `evals`.
- **Зависимости:** U08 (checkpoints), U23 (evals).
- **Acceptance:** malformed patch не ломает workspace; lint/test ошибки доходят до агента; успешный повтор; лимит ретраев; e2e на Python/TS-подобных файлах.
- **Прогноз:** качество edit +3–8%; стоимость -2–8%; скорость +6–20%.

### U02 — Durable run queue + hub/worker protocol (8 SP, P=4.10)
- **Источники:** CL-03.
- **Функционал:** durable FIFO-очередь на session/room с immediate ack, per-session admission/backpressure, лимитом pending, сохранением queued/running, восстановлением interrupted после рестарта, retention; единый hub/worker протокол для PWA/API/Telegram/автоматизаций; метрики очереди.
- **Где:** turn queue/worker, `packages/secretary-data` migrations, API/SSE/WS, `docs/ORCHESTRATION.md`.
- **Зависимости:** U01 (seq/replay), U23 (baseline).
- **Acceptance:** рестарт не теряет принятые runs; queue order/ack; backpressure; дедупликация idempotency; тест на конкурентные запуски; observability.
- **Прогноз:** скорость/надёжность +13–39%; качество +1–2%.

### U11 — Tool deferral + stable tool packs/visibility (8 SP, P=4.03, partially adopted)
- **Источники:** GS-02, BH-02.
- **Функционал (residual):** eager core tools + lazy MCP/расширенные схемы через `enable_tools`; стабильный пак на сессию/режим + per-turn execution gate; tool visibility (model/app/UI), always-load list, deferred-schema лимиты; порядок tools детерминирован для cache.
- **Где:** `apps/api/src/app/turns/tool-packs.ts`, `context-builder.ts`, `packages/decision-core`, MCP/CLI/plugin registry.
- **Зависимости:** U10 (cache), U12 (skills/context).
- **Acceptance:** неиспользуемые schemas не в промпте; per-turn allowlist соблюдается; MCP tool можно загрузить по требованию; кэш стабилен; security tests не ослаблены.
- **Прогноз:** стоимость -4–12%; качество +1–3%; скорость +2–6%.

### U13 — Workspace repo map + read-only context (8 SP, P=3.96)
- **Источники:** AI-01, AI-06.
- **Функционал:** tree-sitter repo map с graph/PageRank-ранжированием по активным файлам/упоминаниям/путям; token budget/refresh/disk cache; read-only vs writable context pins; `.gitignore`/ignore-file исключения из map; вывод карты в контекст только для рабочих/кодовых задач.
- **Где:** новый workspace/repo-map модуль, `context-builder.ts`, PWA workspace UI (позже).
- **Зависимости:** U08 (workspace), U12 (context).
- **Acceptance:** repo map не превышает бюджет; изменения файлов инвалидируют cache; read-only файлы не редактируются; токены кодовых задач снижены; тест на большой репозиторий.
- **Прогноз:** стоимость кодовых задач -10–26%; качество +2–7%; скорость +3–10%.

---

## 5. W4 — Model roles, hooks, automations, Goals (37 SP)

**Состав:** U14 (8), U06 (8), U19 (13), U17 (8).

### U14 — Model harness profiles + architect/editor/weak roles (8 SP, P=3.90)
- **Источники:** AI-03, AI-08, OI-08, BH-04.
- **Функционал:** роли моделей `architect` (план без правок), `editor` (применение с минимальным контекстом), `weak` (заголовки/суммаризация/классификация/commit message), `fast/main/vision`; harness-профили под модели (prompt/tool format/reminders/thinking/cache); metadata/алиасы/лимиты/цены и валидация при старте; benchmark по harness.
- **Где:** `apps/api/src/app/turns/token-efficiency.ts`, `provider-call.ts`, `packages/providers`, `context-builder.ts`, PWA settings.
- **Зависимости:** U10, U15, U23.
- **Acceptance:** каждая роль вызывает нужную модель; unknown model не стартует без безопасного fallback; cost/cache формулы корректны; architect не редактирует; benchmark подтверждает эффект.
- **Прогноз:** стоимость -6–16%; качество +3–7%; скорость +3–10%.

### U06 — Lifecycle hooks + message builders (8 SP, P=3.94)
- **Источники:** GS-04, OI-04, CL-08.
- **Функционал:** typed lifecycle hooks (`beforeRun/afterRun`, `beforeModel/afterModel`, `beforeTool/afterTool`, `onEvent`, `PreCompact/PostCompact`, `PermissionRequest`, `SubagentStart/Stop`, `Stop/Interrupt`) с matcher/timeout/on_failure; `PreToolUse` allow/block; message builders для кастомной компакции/редакции/контекста; JSON payload с `tool_call_id`/`policy_evaluated`; audit hook-решений.
- **Где:** новый hooks runtime/extension point в `packages/secretary-core`/`apps/api`, CLI-tools/MCP approvals, docs/EXTENSIONS.md.
- **Зависимости:** U04 (policy), U01 (event order), U03 (sandbox for hook execution).
- **Acceptance:** hook может заблокировать tool/команду; panic/timeout не ломает run; hooks не получают лишние секреты; deterministic order; тесты allow/block/failure.
- **Прогноз:** безопасность/контроль -8–25%; скорость +6–20%; стоимость -2–6%.

### U19 — Automations/recipes: cron/events/budgets/history (13 SP, P=3.74)
- **Источники:** OH-04, GS-03, CL-04.
- **Функционал:** единая сущность Automation/Recipe: `schedule/cron`, `one_off`, `event/webhook`; typed parameters/input types/defaults; `response.json_schema`; retry с checks/cleanup; `max_budget_per_run`/`max_iterations`; history/status/duration/tokens/cost/stats; pause/resume/trigger-now/update/export/import; HMAC signature, payload filter/debounce/cooldown; timezone; mode exclusive/concurrent; delivery в комнату/чат; security-валидация и snapshot версии.
- **Где:** workflows/reminders/cron + новый automation слой (`apps/api/src/routes/app`, scheduler/worker, `packages/secretary-data`, PWA/Telegram UI), `docs/WORKFLOWS.md`.
- **Зависимости:** U02 (durable queue), U10 (budget/cost), U05 (policy approvals, W5 — до включения автономных опасных шагов; W4 можно строить с manual approvals).
- **Acceptance:** расписание переживает рестарт; webhook с неверной подписью отклоняется; фильтр payload; budget останавливает run; история/статистика; dry-run/validate; e2e cron/webhook.
- **Прогноз:** скорость/ручная работа +16–42%; качество +2–5%; риск контролируется policy/approval.

### U17 — Persistent Goals with budget/circuit breaker (8 SP, P=3.64)
- **Источники:** OI-05.
- **Функционал:** durable Goal-документ (цель, статус, шаги, прогресс, token budget, owner/room); revision CAS; автоматическое продолжение при наличии verified progress; no-progress circuit breaker/backoff; native wake вместо polling; tools create/get/update goal; запрет бесконечного цикла и runaway-стоимости.
- **Где:** новый goals runtime/store/worker, workflows/automations, PWA/Telegram UI.
- **Зависимости:** U02 (queue), U10 (budget), U19 (automation execution).
- **Acceptance:** goal переживает рестарт; при отсутствии прогресса останавливается; budget исчерпан -> stop; CAS-конфликт не теряет обновления; e2e многошаговой цели.
- **Прогноз:** качество длинных задач +3–9%; стоимость -4–12% (меньше циклов); скорость +6–20%.

---

## 6. W5 — UI, voice, plugins, guardian (39 SP)

**Состав:** U24 (5), U21 (13), U07 (8), U05 (13).

### U24 — Task tracker + usage/cost/dev cockpit (5 SP, P=3.44)
- **Источники:** OH-10.
- **Функционал:** видимые шаги/подзадачи/прогресс в PWA/Telegram; usage/cost/cache hit/tool calls/retries панель; список worst turns; базовый файловый/diff/terminal инспектор для рабочих сессий (без замены основного PWA).
- **Где:** `apps/secretary/src/screens`, `apps/api/src/routes/app` usage, observability.
- **Зависимости:** U10, U01.
- **Acceptance:** пользователь видит прогресс и стоимость; цифры совпадают с usage ledger; mobile no-overflow; нет утечки PII.
- **Прогноз:** скорость понимания/контроля +10–23%; стоимость -1–4%.

### U21 — Voice: WebRTC + turn detection/upgrades (13 SP, P=3.11, partially adopted)
- **Источники:** VC-01..05, OI-12.
- **Функционал (residual):** WebRTC-транспорт (или адаптер к нему) как production-вариант рядом с WS; улучшенный turn detection/EOT/шум; barge-in/echo guard уже внедрённые проверить на реальных устройствах; синхронизация spoken-text; метрики first-partial/first-audio/interrupt latency; fallback WS на несовместимых браузерах.
- **Где:** `apps/api/src/app/voice/live`, `apps/secretary/src/voice`, `public/live-pcm-worklet.js`, `docs/VOICE-LIVE.md`.
- **Зависимости:** U23 (live voice evals), U01 (event replay).
- **Acceptance:** barge-in ≤150ms локально; старый TTS не играет после stop; WebRTC handshake/ICE/fallback; метрики в P10-P90; тесты mock-аудио + ручная матрица iPhone/Android/desktop.
- **Прогноз:** скорость/восприятие +16–42%; качество +2–5%; стоимость -2–5%.

### U07 — Plugin isolation/packaging + migration (8 SP, P=3.06)
- **Источники:** GS-07, CL-07, OI-09.
- **Функционал:** plugin manifest с capabilities (tools/hooks/commands/skills/providers), worker-thread/process isolation с timeout/failure containment, per-session plugin policy, install с pin/ref/update-политикой, disable-list, namespaced skills; portable `.agents/skills`/AGENTS.md и импорт Claude Code/Cursor/Codex настроек/скиллов/маркетплейсов; archive verification; оговорка: worker не является security sandbox.
- **Где:** новый plugin runtime/loader, `packages/skills`, CLI-tools, PWA skills UI, docs/EXTENSIONS.md.
- **Зависимости:** U06 (hooks), U03/U04 (sandbox/policy), U12.
- **Acceptance:** падение плагина не роняет процесс; таймаут; capability manifest enforced; secrets не видны; импорт skills не исполняет произвольный код; пиннинг версии и rollback.
- **Прогноз:** качество/экстенсивность +1–4%; стоимость -2–6%; риск supply-chain контролируется.

### U05 — Smart permissions + guardian reviewer (13 SP, P=3.05)
- **Источники:** GS-05, OI-03.
- **Функционал:** режимы `auto/manual/smart`; per-tool Allow/Ask/Never; risk-уровни; guardian reviewer для ограниченного low-risk класса: evidence/контекст, input/output budget, decision/score/shadow-режим, audit; HIGH/UNKNOWN всегда человек/явная политика; пересечение permission profiles для subagents (задел на U16); approval UI с объяснением и альтернативой.
- **Где:** approvals/capabilities API, `packages/cli-tools`, PWA/Telegram approval screens, audit, security docs.
- **Зависимости:** U04, U06 (hooks), U23 (eval), U03.
- **Acceptance:** guardian не может одобрить HIGH/UNKNOWN; shadow-режим не влияет на исполнение; audit содержит evidence/decision; лимит стоимости reviewer; false-positive/false-negative метрики; e2e approval flow.
- **Прогноз:** approval friction/скорость +10–29%; риск -10–30%; стоимость +1–4% (бюджет reviewer).

---

## 7. W6 — Safe URL, ACP/SDK, subagents (39 SP)

**Состав:** U28 (5), U22 (21), U16 (13).

### U28 — Safe URL/page context ingestion (5 SP, P=2.88)
- **Источники:** AI-10.
- **Функционал:** безопасное извлечение страницы по URL: SSRF allowlist/private-IP deny, размер/таймаут/redirect-политика, markdown/text extraction, source URL+timestamp, ошибки scrape не ломают диалог, отключаемость; ссылка как контекст с provenance.
- **Где:** HTTP/web fetch tool/context-builder, security/boundary guard.
- **Зависимости:** U04 (policy/security), U23 (eval).
- **Acceptance:** SSRF-кейсы заблокированы; размер/таймаут; результат содержит provenance; prompt injection не исполняется как инструкция; тесты.
- **Прогноз:** качество/ответы +1–3%; стоимость -2–5%; риск -2–8%.

### U22 — ACP/app-server/SDK/remote + external agents (21 SP, P=2.60)
- **Источники:** OH-08, GS-13, OI-10, CL-12.
- **Функционал:** ACP-адаптер (внешний CLI-агент как backend/специалист: Claude Code/Codex/Gemini/OpenCode), JSON-RPC over stdio, secrets через store, sandbox/approval, трансляция событий; стабильный app-server протокол с typed events/elicitation/resume; remote exec/worker protocol; Codex/ACP-совместимый headless/SDK слой; generated schemas; Grisha как ACP server (позже).
- **Где:** новый `packages/acp`/`packages/protocol`, `apps/api` app-server/session service, runtime, docs.
- **Зависимости:** U03, U04, U05, U01/U02.
- **Acceptance:** ACP handshake/initialize/events/cancel; процесс не выходит за sandbox; secrets не логируются; reconnect/resume; schema compatibility tests; remote exec ограничен allowlist.
- **Прогноз:** скорость интеграций +13–32%; стоимость -2–6%; риск -3–12%; future option высокий.

### U16 — Subagents/teams + strict guardrails (13 SP, P=2.59)
- **Источники:** OH-06, GS-08, OI-07, CL-06.
- **Функционал:** subagent/child conversation с изолированным контекстом и возвратом краткого результата; лимит параллельности (по умолчанию ≤5), max turns/timeout, запрет рекурсивного спавна (или строгий depth cap), permission intersection, запрет schedule-изменений из subagent, ограничение tools/MCP, per-subagent budget, live progress и audit; teams: persistent task board/mailbox/mission log + coordinator tools (после базовых subagents).
- **Где:** новый subagent orchestrator, turn worker/store, PWA/Telegram UI, approvals.
- **Зависимости:** U05, U10, U23, U02.
- **Acceptance:** subagent не наследует лишние права; не может спавнить бесконечно; бюджет/timeout; результат возвращается родителю; audit/ID; e2e параллельного запуска.
- **Прогноз:** скорость/пропускная способность +10–29%; качество +3–8%; стоимость -3–10%; риск ограничен guardrails.

---

## 8. W7 — Connectors and episodic memory (34 SP)

**Состав:** U20 (13), U18 (21).

### U20 — Connectors + thread bindings + sender policy (13 SP, P=2.38)
- **Источники:** CL-05.
- **Функционал:** реестр channel/connector адаптеров (Telegram/PWA уже есть; добавить Slack/Discord/Google Chat/WhatsApp/Linear по приоритету), привязка thread<->session, sender allow/deny hook-command, webhook/socket режимы, доставка результатов automation в чат, единая нормализация вложений/команд.
- **Где:** новый `packages/connectors`/API routes, sessions/automations, PWA settings, docs.
- **Зависимости:** U05, U19, U04.
- **Acceptance:** неизвестный/adversarial sender не получает доступ; thread binding сохраняется; connector failure изолирован; нет auto-approve без allowlist; tenant scope.
- **Прогноз:** скорость/охват +10–29%; качество +1–3%; стоимость -2–5%.

### U18 — Episodic memory extraction + consolidation pipeline (21 SP, P=2.34)
- **Источники:** OI-06.
- **Функционал:** двухфазный pipeline: (1) extraction из завершённых rollouts/turns: structured fields, secret redaction, lease/retry/backoff, provenance; (2) consolidation: dedupe/rank по usage/recency, citations/usage telemetry, git/versioned baseline, consolidation subagent без сети/approval/local write, генерация candidate skills; opt-in tenant/room scope; лимит LLM-OPEX; read path с citations.
- **Где:** `packages/secretary-data` (episodic memory tables/FTS), background worker, context-builder read path, PWA memory UI, docs/LEARNING.md.
- **Зависимости:** U09, U10, U14, U23; tenant/privacy gate G3.
- **Acceptance:** секреты вырезаны; память не смешивается между tenant/room; citations корректны; consolidation не тратит больше бюджета; можно отключить/удалить; quality eval показывает прирост без регресса.
- **Прогноз:** качество/персонализация +3–9%; риск -2–8%; OPEX +1–3% LLM (учитывается в forecast).

---

## 9. W8 — Worktree Kanban, watch, QA computer-use (21 SP)

**Состав:** U25 (8), U29 (8), U26 (5).

### U25 — Worktree-per-task Kanban/parallel tasks (8 SP, P=2.62)
- **Источники:** CL-11.
- **Функционал:** задача/карточка Kanban в отдельном git worktree + терминал; параллельные агенты; зависимости автозапуска; inline diff-комментарии агенту; auto-commit/PR только по настройке; безопасная очистка worktree; изоляция незакоммиченных изменений между задачами.
- **Где:** workspace/checkpoints, PWA Kanban UI, worker/queue.
- **Зависимости:** U08, U16, U23.
- **Acceptance:** worktree создаётся/удаляется безопасно; зависимости; агенты не видят чужие изменения; PR/commit по policy; e2e.
- **Прогноз:** скорость/параллелизм +10–29%; стоимость -1–4%.

### U29 — Watch-triggered dev sessions (8 SP, P=2.47)
- **Источники:** AI-09.
- **Функционал:** opt-in watch по файлам/маркерам (`AI!`/`AI?`/аналог) с debounce и разрешёнными путями; запуск dev-сессии только по явному маркеру/настройке; approvals для опасных команд; audit; kill switch.
- **Где:** workspace watcher/CLI/desktop, host tools, docs.
- **Зависимости:** U08, U16, U04.
- **Acceptance:** без маркера не срабатывает; путь вне разрешённых игнорируется; опасные команды требуют approval; нет runaway-циклов; e2e/юнит.
- **Прогноз:** скорость/удобство +3–13%; стоимость -2–5%.

### U26 — QA/computer-use skill (5 SP, P=1.67)
- **Источники:** OI-11.
- **Функционал:** внешний QA/computer-use harness (browser/native) как gated skill: только в разрешённых средах, с sandbox/approval/audit; не даёт произвольный доступ к хосту; артефакты скриншотов/логов; лимиты времени/стоимости.
- **Где:** skills/plugin layer, sandbox runtime, eval/QA docs.
- **Зависимости:** U03, U04, U23.
- **Acceptance:** запуск только с approval/в sandbox; артефакты сохраняются; нет доступа к секретам; e2e сценарий проверки UI.
- **Прогноз:** качество/UI-проверки +1–3%; стоимость -1–3%; риск -2–8% (при gate).

---

## 10. Что не внедряем в этот scope

См. полный rejection log в [COMPETITOR-ADOPTION.md](COMPETITOR-ADOPTION.md). Кратко:
- не заменяем PWA/ядро Гриши на Agent Canvas, Goose/Rust, Cline/монорепо или Open Interpreter/Codex-форк;
- не переносим Python/Rust/Go-сервисы как основной runtime;
- не включаем default autonomous/YOLO, auto-approve без allowlist, blanket-approval subagents;
- не используем worker threads плагинов как security sandbox;
- не заменяем SQLite/tenant-память на `MEMORY.md`/Memory Bank;
- не включаем 500 итераций/planning/subagents без бюджетов и лимитов;
- не включаем необратимые/closed-source части конкурентов и код без совместимой лицензии.

---

## 11. Definition of Done для всего плана

1. Все 29 U-семейств реализованы или явно переведены в `deferred/rejected` с записью в документе.
2. Каждый U-пункт имеет feature flag, тесты, audit/telemetry, документацию и владельца.
3. W1 security gates пройдены до включения автономных tools/плагинов/multi-agent.
4. Прогнозы сверены с baseline; отклонения >30% или регресс качества >3-5 п.п. разобраны и исправлены.
5. Все 69 исходных ID имеют финальный статус (`adopted/partial/deferred/rejected`) и ссылку на реализацию или причину.
6. `npm run build`, `typecheck`, `lint`, unit/API/e2e/security/evals и `doc-check` зелёные после последних изменений.
7. При риске/инциденте есть rollback по feature flag и безопасный путь восстановления.


---

## 12. V5 (PLAN-GRIHA-V5-AUDITED): U-G5-01…U-G5-34

Все пункты ниже реализованы и приняты (см. `PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv`, `waves/W*-REPORT.md`, `PLAN-GRIHA-V5-AUDITED/QA-REPORT.md`).


- **U-G5-01** — Директивы памяти и supersede-in-place. Статус: `adopted`.
- **U-G5-02** — Trust/provenance память и auto-capture. Статус: `adopted`.
- **U-G5-03** — Ревизии chat-памяти и restore. Статус: `adopted`.
- **U-G5-04** — Memory UI: trust-бейджи и история. Статус: `adopted`.
- **U-G5-05** — Dream-консолидация с dry-run/approval. Статус: `adopted`.
- **U-G5-06** — Слои памяти и citations в recall. Статус: `adopted`.
- **U-G5-07** — Автоматизации: deliver_to + notify. Статус: `adopted`.
- **U-G5-08** — Изолированный контекст запуска. Статус: `adopted`.
- **U-G5-09** — Deep-links автоматизаций. Статус: `adopted`.
- **U-G5-10** — CLI local trigger со stdin. Статус: `adopted`.
- **U-G5-11** — Управление автоматизациями из чата. Статус: `adopted`.
- **U-G5-12** — Takeover отменяет доставку. Статус: `adopted`.
- **U-G5-13** — Permission modes на сессию. Статус: `adopted`.
- **U-G5-14** — Правила авторитета апрувов. Статус: `adopted`.
- **U-G5-15** — Exec allowlist/strict policy/explain. Статус: `adopted`.
- **U-G5-16** — Device pairing с TTL. Статус: `adopted`.
- **U-G5-17** — Threat model и exposure runbook — [docs/security/THREAT-MODEL.md](security/THREAT-MODEL.md), [docs/security/EXPOSURE-RUNBOOK.md](security/EXPOSURE-RUNBOOK.md). Статус: `adopted`.
- **U-G5-18** — griha doctor CLI. Статус: `adopted`.
- **U-G5-19** — Fork чата + temporary chat. Статус: `adopted`.
- **U-G5-20** — Bulk-архив stale 7d + undo. Статус: `adopted`.
- **U-G5-21** — Очередь collect/followup + send-now. Статус: `adopted`.
- **U-G5-22** — Progress card persist + ARIA. Статус: `adopted`.
- **U-G5-23** — @-упоминания и контекстные режимы. Статус: `adopted`.
- **U-G5-24** — Источники под ответом (citations UI). Статус: `adopted`.
- **U-G5-25** — Shareable chat snapshot. Статус: `adopted`.
- **U-G5-26** — Usage и file graph в run-detail. Статус: `adopted`.
- **U-G5-27** — Cross-encoder reranker (optional). Статус: `adopted`.
- **U-G5-28** — Каталог персон. Статус: `adopted`.
- **U-G5-29** — Фильтры источников знаний. Статус: `adopted`.
- **U-G5-30** — Каталог скиллов (read-only). Статус: `adopted`.
- **U-G5-31** — E2E + полный прогон + QA-отчёт. Статус: `adopted`.
- **U-G5-32** — Документация, ADR, реестр adoption. Статус: `adopted`.
- **U-G5-33** — Event-intents (напоминание по событию). Статус: `adopted`.
- **U-G5-34** — Standing orders / программы. Статус: `adopted`.
- **U-G5-17 (security docs)** — [THREAT-MODEL.md](security/THREAT-MODEL.md) и [EXPOSURE-RUNBOOK.md](security/EXPOSURE-RUNBOOK.md).
