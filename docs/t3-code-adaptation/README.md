# Планы внедрения T3 Code-паттернов в Гришу

Серия планов к обсуждению «что взять из T3 Code». Каждый файл - отдельный пункт внедрения, внутри - подпункты, контракты, файлы, технологии, оптимизация, тесты и критерии приёмки.

## Принципы

1. **Не копировать T3 Code целиком.** T3 Code - control plane для coding-агентов. Гриша - персональный секретарь. Берём протоколы, permission-модель и UX, а не worktrees/diff/terminal как ядро.
2. **Сначала протокол, потом UI.** Любая функция должна иметь событие/контракт в backend до появления экрана в PWA/Telegram.
3. **Обратная совместимость.** Новые поля/маршруты добавляются аддитивно; существующие `/api/mini/*`, `/api/widgets/*`, `/api/app/*`, Telegram-бот и Пульт не ломаются.
4. **DeepSeek-first.** Провайдерский слой по умолчанию работает с DeepSeek; остальные провайдеры и ACP-адаптеры включаются опционально.
5. **Каждое действие - через capability.** Approval/permission проверяется на сервере, UI - только отображение.
6. **Фича-флаги.** `GRIHA_T3_THREADS`, `GRIHA_T3_APPROVALS`, `GRIHA_T3_REMOTE`, `GRIHA_T3_ACP`, `GRIHA_T3_MCP` (и т.п.) позволяют включить/откатить этап.
7. **Лицензия.** Перед копированием любого исходного кода T3 Code проверить лицензию репозитория; по умолчанию переписываем на наши контракты.

## Карта планов и приоритеты

> **Итоговый разбор кода T3 и оптимальный список внедрения:** [00-code-analysis.md](./00-code-analysis.md). Ниже - детальные планы по каждому выбранному пункту.

| Файл | Пункт | Приоритет | Зависит от |
|---|---|---|---|
| [00-code-analysis.md](./00-code-analysis.md) | Глубокий разбор T3 Code, что берём кодом/паттерном/не берём | P0 (решение) | - |
| [01-thread-protocol.md](./01-thread-protocol.md) | Thread/turn event protocol и resumable stream | P0 | `turns/turn_events` в `packages/secretary-data` |
| [02-steering-queue.md](./02-steering-queue.md) | Steering, очередь и отмена хода | P0 | 01 |
| [03-approvals.md](./03-approvals.md) | Approvals UX и permission modes | P0 | 01, `ApprovalService` |
| [04-capabilities.md](./04-capabilities.md) | Scoped capabilities и policy enforcement | P0 | 03 |
| [05-provider-gateway.md](./05-provider-gateway.md) | Provider gateway, capability matrix, каталог моделей | P1 | `@griha/providers` |
| [06-acp-coding-adapter.md](./06-acp-coding-adapter.md) | ACP-адаптер для внешних coding-агентов | P3 | 05, sandbox |
| [07-remote-control-plane.md](./07-remote-control-plane.md) | Remote/control plane: сессии, токены, RPC | P1 | существующие `peers`/`control` |
| [08-linked-environments.md](./08-linked-environments.md) | Linked environments / удалённые машины | P2 | 07 |
| [09-pwa-thread-timeline.md](./09-pwa-thread-timeline.md) | PWA: thread timeline и события инструментов | P0 | 01 |
| [10-pwa-approvals-providers.md](./10-pwa-approvals-providers.md) | PWA: approvals-центр, permission modes, provider picker | P0 | 03, 05 |
| [11-background-tasks-subagents.md](./11-background-tasks-subagents.md) | Фоновые задачи, subagents, очередь | P2 | 02, worker |
| [12-mcp-skills.md](./12-mcp-skills.md) | MCP-реестр и skills | P2 | 04 |
| [13-env-health-safe-update.md](./13-env-health-safe-update.md) | Health, наблюдаемость, safe update/rollback | P1 | deploy |
| [14-optional-coding-sandbox.md](./14-optional-coding-sandbox.md) | Worktrees, sandbox, diff/PR (опционально) | P4 | 06 |
| [15-roadmap.md](./15-roadmap.md) | Волны внедрения и порядок PR | - | все |

## Что уже есть в Грише (переиспользуем)

- `packages/secretary-data/src/store.ts` - `turns`, `turn_events`, `conversations`, `messages`, `tasks`, `reminders`, `memory`, `providers`, `notifications`.
- `apps/api/src/routes/app/chat.ts` - POST сообщения, SSE `/chat/turns/:turnId/stream`, cancel.
- `apps/api/src/app/turns/worker.ts` - `TurnWorker`, tool-call цикл, mock/DeepSeek провайдер.
- `packages/providers` - OpenAI-compatible/DeepSeek адаптер, Mock, AES-256-GCM, роли моделей.
- `apps/secretary` - PWA: чат, SSE, задачи, память, провайдеры, виджеты, настройки.
- `apps/api/src/routes/peers.ts`, `apps/api/src/peer-links.ts`, `apps/api/src/routes/auth.ts`, `apps/api/src/control.ts` - remote/OAuth-заготовки (из Griha 3.0).
- `apps/agent/.pi/extensions/approval-gate/ApprovalService.ts` - approvals.sqlite, action binding.
- `apps/agent/src/runtime/orchestration/*` - durable events/receipts/outbox.
- `apps/agent/src/runtime/mcp/*`, `runtime/toolsets/*`, `runtime/skill/*` - MCP/инструменты/skills.

## Общие контракты

### Event envelope

```ts
export interface TurnEvent<T = unknown> {
  id: string;
  turnId: string;
  conversationId: string;
  seq: number;
  type:
    | "turn.started"
    | "message.delta"
    | "message.completed"
    | "thinking.delta"
    | "tool.started"
    | "tool.finished"
    | "tool.failed"
    | "approval.required"
    | "approval.resolved"
    | "queue.updated"
    | "error"
    | "done";
  payload: T;
  createdAt: string;
}
```

### SSE-контракт

- `id: <seq>` в каждом событии;
- `event: <type>`;
- `data: <json>`;
- reconnect: `Last-Event-ID` или `?afterSeq=`;
- heartbeat `: ping` каждые 15 секунд;
- терминальные события: `done` / `error`;
- `X-Accel-Buffering: no` и `Cache-Control: no-cache`.

### Общие критерии готовности

- Новый функционал покрыт unit + integration тестами.
- Есть фича-флаг и путь отката.
- Метрики: latency, error rate, events/sec, approvals latency.
- Аудит действий без PII/секретов.
- Обновлена документация (`docs/`), схема БД мигрируема.
