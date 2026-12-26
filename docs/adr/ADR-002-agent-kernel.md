# ADR-002: Единый Agent Kernel и канальные адаптеры

**Статус:** принято (2026-12-26) · **Контекст:** PWA, Telegram, Mini App, CLI/MCP/ACP должны иметь одну бизнес-логику.

## Решение

1. Вводится workspace-пакет `@griha/agent-kernel` как единственный владелец контрактов `ActorContext`, `ToolSpec`, `DecisionPlan`, `RunGraph`, `ToolResult`.
2. Каналы (PWA, Telegram, Mini App, API, CLI, cron) отвечают только за нормализацию входа в `ActorContext`, подписку на события и отображение результата.
3. `ToolRegistry` — единственный источник видимости и разрешения tools. `DEFAULT_TOOL_MANIFEST`, `@griha/tool-catalog`, PWA registry и Telegram extensions становятся адаптерами/регистрациями, а не отдельными policy engines.
4. `DecisionPlan` подписывается SHA-256 hash по canonical JSON (опционально HMAC), проверяется перед каждым исполнением; `allowedTools=[]` означает запрет, а не fallback ко всем инструментам.
5. Политика, бюджет, approval, idempotency и схема проверяются кодом и БД, а не моделью. `approval_*`/`policy_*`/`budget_*` tools остаются запрещёнными модели.
6. Все новые ветки исполнения идут за feature flags `GRIHA_KERNEL_MODE=off|shadow|enforce`, `GRIHA_TOOL_REGISTRY_MODE=legacy|dual|canonical`; по умолчанию shadow/legacy, чтобы исключить регресс.

## Последствия

- Новые каналы не реализуют собственные правила выбора tools и approval.
- Любая tool-функция принимает `ActorContext`, а не отдельные `tenantId`/`userId` из model args.
- Изменения контрактов проходят через версию контракта и тесты hash stability/scope intersection.
- Проверка: `npm test -w @griha/agent-kernel`, `npm test -w @griha/api`.
