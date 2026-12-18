# 10. Инструменты, MCP/OpenAPI и интеграции

## 1. Цель
Агент умеет действовать: задачи/напоминания, заметки, файлы, отчёты, Telegram, календарь/почта, MCP-инструменты. Каждое действие имеет capability, схему, лимиты и (для опасных) approval.

## 2. Текущее состояние
- Нативные инструменты в `apps/agent/.pi/extensions/*` (coffee-timesheet, documents, reports, widgets, moderation, memory, reminders, cron, files, etc.).
- `apps/agent/src/runtime/mcp/*` — MCP клиент/сервер, `apps/api/src/routes/mcp.ts` — MCP JSON-RPC.
- `apps/agent/src/runtime/toolsets/*` — активация наборов инструментов; `apps/agent/src/capabilities/*` — capability scopes.
- `apps/agent/src/providers/providers.ts` — noop-провайдеры внешних систем (calendar/email/CRM/travel/accounting): точки подключения.
- `apps/agent/src/runtime/security/*` + approvals — capability/approval binding.

## 3. Технологии
- **MCP** (`@modelcontextprotocol/sdk` при необходимости; существующий runtime/mcp адаптировать) — транспорт stdio/SSE/streamable HTTP.
- **OpenAPI/HTTP connectors** — `zod`/TypeBox-схемы, `fetch`/undici; allowlist host/методов.
- **pi-agent extensions** для нативных tools (TypeBox).
- **Approvals** — существующий approval gate; capability scopes; audit.
- Песочница/таймауты: отдельный процесс/контейнер для MCP-серверов опционально; лимит времени/размера результата.

## 4. Реестр инструментов
```ts
export interface ToolDefinition {
  name: string;                    // уникальное, snake_case
  description: string;
  parameters: TypeBoxSchema;       // или JSON Schema
  capability: string;              // "tasks.write", "telegram.send", "calendar.write", ...
  requiresApproval?: boolean | ((args: unknown) => boolean);
  channel?: Array<"telegram"|"pwa"|"voice"|"cron">; // где доступен
  handler: (args: unknown, ctx: ToolContext) => Promise<ToolResult>;
  timeoutMs?: number;
  maxResultBytes?: number;
}
export interface ToolContext {
  tenantId: string; userId: string; conversationId: string; turnId: string;
  channel: Channel; signal: AbortSignal; capabilities: string[];
  emitProgress: (e: {stage: string; detail?: string}) => void;
}
```
- Реестр формируется из:
  1. native extensions (в agent);
  2. MCP servers (per tenant/user, allowlist);
  3. OpenAPI connectors (per integration).
- Для каждого turn: `tools = registry.list({channel, capabilities})`; в LLM отправляются только разрешённые и релевантные схемы (по каналу/интенту), лимит количества.

## 5. Capabilities и approvals
- Перед вызовом: `if (!ctx.capabilities.includes(tool.capability)) → tool_result error "forbidden"`.
- `requiresApproval`: создать approval с канонизированными аргументами + hash; turn переходит в `waiting_approval`; PWA/Telegram показывают карточку; после approve — проверка hash/аргументов и выполнение.
- Опасные категории:
  - внешние отправки (Telegram/email/messages);
  - деньги/платежи;
  - изменение календаря/задач других людей;
  - удаление данных;
  - выполнение кода/команд.
- Идемпотентность: `idempotencyKey = turnId:toolCallId`; side-effect tools хранят receipt; повторный вызов возвращает тот же результат.
- Аудит: `tool.started`/`tool.finished` (имя, длительность, ok/error) без PII/секретов; аргументы — только в approval (маскированные).

## 6. MCP/OpenAPI коннекторы
- Пользователь добавляет MCP-сервер в настройках (URL/stdio command, allowlist, capabilities).
- В SaaS: запретить arbitrary stdio/URL; только разрешённые оператором серверы; защита от SSRF (private IP/localhost запрещены в SaaS).
- OpenAPI: импорт спецификации → генерация JSON Schema для tools; фильтр операций по allowlist; OAuth/API-key секреты в vault.
- Таймаут 15–30 с; результат > N КБ → сохранить в файл/артефакт и вернуть ссылку/саммари.

## 7. Интеграции первого этапа
| Интеграция | Статус | Реализация |
|---|---|---|
| Задачи/напоминания | нативная | `tasks`/`reminders` tables + tool + scheduler |
| Telegram send | нативная | существующий bot bridge, capability `telegram.send`, approval для групп |
| Виджеты Mini App | нативная | `packages/widgets` + `telegram-mini-widgets` (уже есть) |
| Отчёты/табель PDF | нативная | `coffee_timesheet_pdf`, `generate_report` (уже есть) |
| Память | нативная | `memory` tools + API |
| MCP | v1 | существующий runtime/mcp + реестр per-user |
| Календарь/почта | v2 | OAuth provider + tools; пока noop provider |
| Файлы/документы | v1 | upload/download, OCR существующий |

## 8. Где код
```text
packages/secretary-core/src/tools.ts       # ToolDefinition, Capability
apps/agent/src/runtime/toolsets/secretary-registry.ts
apps/agent/src/runtime/mcp/*               # адаптер к реестру
apps/agent/.pi/extensions/secretary-tools/index.ts   # native tools: tasks, memory, notifications
apps/api/src/app/providers/*               # OAuth-секреты интеграций (позже)
apps/api/src/routes/app/integrations.ts
apps/secretary/src/routes/integrations.tsx
```

## 9. Оптимизация
- Не отправлять модели все инструменты: выбор по интенту/каналу + cap (например, ≤ 20 tools). Кэшировать схемы.
- Параллельные независимые tool calls — только если безопасно и разрешено; иначе последовательно.
- Tool output сжимать (JSON-схема/таблица) и ограничивать; большие файлы — артефакты.
- Кэш MCP `tools/list` с TTL; health-check серверов при старте/по расписанию.
- Таймауты и circuit breaker на внешние сервисы.

## 10. Тестирование
- Unit: registry filters by capability/channel; approval predicate; idempotency; schema validation.
- Integration: fake MCP server (stdio/HTTP) → tool call; timeout/error; approval flow pause/resume; Telegram send approval.
- Security: попытка вызвать tool без capability/approval → forbidden; SSRF к localhost/private IP в SaaS; prompt injection из tool-output не заставляет вызывать опасный tool без approval.
- Regression: существующие extensions/tests зелёные.
- E2E: PWA: «создай задачу/напомни» → tool → задача видна в UI; «отправь в Telegram» → approval → отправка.

## 11. Критерии приёмки
- [ ] Реестр инструментов работает для native/MCP/OpenAPI; фильтрация по каналу/роли.
- [ ] Опасные действия требуют approval и аудируются; idempotency работает.
- [ ] MCP-сервер можно подключить/отключить; ошибки не роняют turn.
- [ ] PWA и Telegram используют одни и те же tools.
- [ ] Тесты security/approval зелёные.

## 12. Риски
- Prompt injection через внешние данные (email/web/MCP) — не давать tools без capability, approvals для side-effects, пометка untrusted data в контексте.
- Разные версии MCP-протокола — фиксировать поддерживаемую версию, таймауты.
- Утечка секретов интеграций — vault + маскирование; OAuth refresh tokens шифровать.
