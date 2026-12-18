# 12. MCP-реестр и skills

## Цель
Подключать внешние инструменты через MCP и переиспользуемые сценарии через skills, как в T3 Code/Griha runtime, но с единым реестром, capability-проверками и безопасной жизненной цикличностью.

## Текущее состояние
- `apps/agent/src/runtime/mcp/` - `registry.ts`, `transport.ts`, `runsc-spawn.ts`.
- `apps/agent/src/runtime/skill/` - `versioning.ts`, `disclosure.ts`, `diff.ts`.
- `apps/agent/src/runtime/toolsets/` - activation/toolsets; `apps/agent/.pi/extensions/*` - десятки инструментов.
- PWA/worker используют ограниченный набор native tools; MCP в `/api/app` ещё не подключён.

## Подпункты и решения

### 12.1. Единый Tool Registry
- В `packages/secretary-core`/`apps/api` (или shared `@griha/tools`) описать:
```ts
interface ToolDescriptor {
  name: string;
  title: string;
  description: string;
  schema: JSONSchema;
  source: "native" | "mcp";
  serverId?: string;
  capabilities: Capability[];
  risk: "low" | "medium" | "high";
  timeoutMs: number;
}
```
- Native tools (tasks/reminders/memory/widgets/...) регистрируются в реестре.
- Worker и Telegram-агент берут tools из реестра с фильтром по capability/режиму.

### 12.2. MCP lifecycle
- Подключение сервера: `mcp_servers` (`id, name, transport: stdio|sse|http, command/url, envRefs, enabled, capabilities, lastHealth`).
- Sealed secrets: env/токены MCP хранить в vault/шифрованно, не отдавать в LLM.
- На старте/по запросу: `initialize`, `tools/list`; кэш списка с TTL; health/timeout.
- Транспорт: `stdio` для локальных, `http/sse` для удалённых; reconnect/backoff.
- Каждый MCP tool получает namespace `mcp_<server>__<tool>` и capability `tools.external`/`tools.write` (по аннотациям/настройке).

### 12.3. Skills
- Skill = описание + промпт/инструкции + список tools + опциональные проверки/скрипты.
- Версионирование (`runtime/skill/versioning.ts`), diff/review перед активацией.
- Activation: `toolsets.ts` выбирает skill/tools по intent; в PWA/Telegram можно включить/выключить skill.
- Skills не дают новых прав: только сужают/комбинируют доступные tools.
- Импорт skill из внешнего источника - только после валидации manifest и approve.

### 12.4. Безопасность
- Prompt injection: результаты MCP считаются untrusted; не давать им управлять системными инструкциями/approvals.
- Ограничение частоты/таймаута/размера ответа MCP; circuit breaker.
- Секреты MCP не попадают в логи; OAuth-токены MCP шифруются и обновляются.
- Аудит вызовов MCP: server, tool, duration, status (без аргументов с PII по умолчанию).

### 12.5. API/UI
- `GET /api/app/mcp/servers`, `POST /api/app/mcp/servers`, `POST /:id/test`, `PATCH/DELETE`.
- `GET /api/app/skills`, `POST /:id/enable|disable`.
- PWA: экран «Инструменты»: MCP servers, статус, список tools, skills.
- В чате tool-карточки показывают источник (`mcp:server`).

## Файлы
- `packages/secretary-core/src/tools.ts`.
- `apps/api/src/app/mcp/registry.ts`, `routes/app/mcp.ts`.
- `apps/agent/src/runtime/mcp/*` - адаптировать/переиспользовать transport.
- `apps/agent/src/runtime/skill/*`, `toolsets/*`.
- `apps/secretary/src/app.ts` - экран Tools/MCP.

## Оптимизация
- Кэшировать `tools/list`; reconnect только при ошибке.
- Вызывать MCP с timeout/AbortSignal, не блокировать worker.
- Ограничить число tools в prompt (top-N по релевантности/skills), иначе раздувается контекст.
- Для тяжёлых MCP - только через explicit tool call, не автоподгрузка.

## Тестирование
- Fake MCP server (stdio/http): initialize/list/call/errors/timeout.
- Capability: MCP tool с `tools.write` требует approval в strict; недоступен viewer.
- Prompt injection test: tool result с инструкцией не меняет policy/approvals.
- Skill: enable/disable, версия/diff, импорт невалидного manifest отклонён.
- E2E PWA: добавить MCP server, увидеть tools, вызвать в чате.

## Критерии приёмки
- MCP tools доступны агенту только через реестр и capability-проверки.
- Секреты MCP не утекают в LLM/логи/клиент.
- Skills версионируются и не расширяют права.
