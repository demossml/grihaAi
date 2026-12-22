# 07. Триггеры и инструменты Гриши

Источник: [Общий план](../GRIHA-EVOLUTION-CONTOUR-PLAN-2026-12-22.md), разделы 8–9.

## 1. Цель

Запускать расследование из Гриши и автоматически по ошибке, не давая обычным пользователям доступ к контуру и не изменяя код Core.

## 2. Инструменты (только владелец)

PWA и Telegram получают общий набор:

- `evolution_start_investigation(question?, scope?, context?, budget?)`
- `evolution_get_investigation(investigation_id)`
- `evolution_get_report(report_id)`
- `evolution_list_errors(status?, limit?)`
- `evolution_logs_query(filters)`
- `evolution_logs_sql(query)` — read-only SQL через `LogQueryService` Evolution

Реализация:
- PWA: определения в `worker.ts`, метаданные в `PWA_TOOL_META`, `EvolutionClient` из `@griha/core`.
- Telegram: расширение `apps/agent/.pi/extensions/evolution/index.ts`, подключено в `SUB_SESSION_EXTENSIONS`.
- Доступ проверяется по роли `owner` (PWA) / `isOwnerUserId` (Telegram).
- Все вызовы идут через Evolution API с `EVOLUTION_AGENT_TOKEN`; ошибки возвращаются модели как `{ok:false,error}`.
- В DecisionCore добавлен домен `evolution`, правила `evolution.investigate`, `evolution.feedback`, `evolution.errors`, `evolution.messages` и manifest-записи инструментов.

## 3. Команды владельца

Детерминированный парсер `parseEvolutionCommand` в `@griha/core`:

- «Подними контур исследования» → `manual`, `last_window` 24h + текущая беседа;
- «Исследуй последние N сообщений» → `manual`, `last_messages` N + conversation_id;
- «Проверь ошибки за час» → `manual`, `last_window` 1h, `severity=ERROR`;
- «Гриша, ты ошибся…» → `user_feedback`, `last_messages` 10 + `context.correction`, `turn_id`, `conversation_id`, `message_ids`.

В PWA `TurnWorker.maybeRunEvolutionCommand` и в Telegram `TelegramSessionPool.runPrompt` команда владельца обрабатывается до вызова LLM: создаётся investigation, пользователь получает `investigation_id`, модель не может «потерять» команду. Для остальных случаев доступны инструменты `evolution_*`.

## 4. Автоматический запуск по ошибке

В Evolution добавлен `InvestigationTrigger`, подписанный на `EventBus` после `Observer`:

- срабатывает на `ERROR`/`CRITICAL`/`FATAL` и error-типы событий;
- пропускает ожидаемые validation/policy ошибки;
- дедупликация по fingerprint + cooldown (`triggers.cooldown_minutes`, по умолчанию 60);
- ограничение активных расследований (`triggers.max_concurrent`, по умолчанию 1);
- создаёт investigation с `trigger='error'`, scope `{kind:'error', fingerprint}` и контекстом события;
- аудит `investigation.auto_created`.

Конфигурация:

```yaml
triggers:
  auto_investigate: true
  cooldown_minutes: 60
  max_concurrent: 1
```

Автозапуск активен только если настроен LLM (`EVOLUTION_LLM_API_KEY`).

## 5. Проверки

- `@griha/core`: тесты `parseEvolutionCommand` — команды, ошибки, фидбек, обычные сообщения.
- `@griha/decision-core`: Evolution-домен и выбор всех шести tools.
- `grisha-evolution`: `tests/triggers.test.ts` — auto-create, cooldown, max concurrency, skip validation.
- Живой тест: команда владельца через PWA/Telegram создаёт investigation; `GET /api/v1/investigations/:id` возвращает статус; `evolution_get_report` отдаёт отчёт.

## 6. Что не входит

- запись в код Core, merge и автодеплой;
- автоматическая доставка отчёта в чат без запроса (отчёт доступен через `evolution_get_report` и API).
