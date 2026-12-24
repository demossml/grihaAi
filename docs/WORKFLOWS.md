# Workflows

`@griha/workflows` содержит типизированные встроенные сценарии. Их выполняет фоновый `TurnWorker` (`apps/api/src/app/turns/worker.ts`), сохраняя состояние в SQLite: `workflow_runs`, `workflow_steps`, `workflow_signals`, `workflow_schedules`.

## Шаги

| Шаг | Назначение |
|---|---|
| `tool` | Вызов безопасного read-only инструмента (`task_list`, `memory_search`, `knowledge_*`, `coffee_sales_sellers`, `evolution_*`) |
| `wait_signal` | Остановка в `waiting_signal` до `workflow_signal` |
| `delay` | Остановка до `wait_until` (сохраняется в БД) |
| `approval` | Создание `app_approval`; run ждёт решения owner и продолжается после approve |
| `branch` | Условный переход: `when: "$state.<key>"` или `"false"` пропускает следующий шаг |

Встроенные сценарии:

- `coffee_sales_report` — рейтинг продавцов 6.7 Coffee;
- `knowledge_brief` — поиск по базе знаний;
- `knowledge_brief_confirm` — поиск + ожидание сигнала `confirm`;
- `task_overview` — список задач;
- `task_overview_confirm` — список задач + approval;
- `self_reflection` — ошибки Evolution + approval.

## API и инструменты

- PWA tools: `workflow_start`, `workflow_status`, `workflow_list`, `workflow_cancel`, `workflow_signal`.
- HTTP API:
  - `GET /api/app/workflows`
  - `GET /api/app/workflows/:id`
  - `POST /api/app/workflows/:id/cancel`
  - `POST /api/app/workflows/:id/signal`
  - `GET/POST /api/app/workflows/schedules`
- Расписание запускается в `TurnWorker.tick()` через `dispatchDueWorkflowSchedules()`.

## Ограничения

- Встроенные workflow используют только read-only tools; side effects выполняются через отдельные approval-gated инструменты.
- Нет исполнения произвольного TypeScript/JavaScript от LLM.
- Worker один; lease-аренда между несколькими worker-экземплярами не реализована.
- `branch` в v1 — простой переход с пропуском следующего шага, без полноценного DSL выражений.
