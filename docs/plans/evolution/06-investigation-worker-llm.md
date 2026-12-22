# 06. Worker расследований, реальный LLM и отчёт

Источник: [Общий план](../GRIHA-EVOLUTION-CONTOUR-PLAN-2026-12-22.md), раздел 11 «Этап 3».

## 1. Цель

Запускать тяжёлое расследование только по запросу или триггеру, собирать evidence pack из логов, давать модели вызывать `LogQueryService`, получать отчёт и сохранять его без изменения кода Гриши.

## 2. Решение

- Worker работает внутри `grisha-evolution.service` как отдельный polling-loop по таблице `investigations`.
- Запуск только при статусе `queued`; без триггера LLM не вызывается.
- Провайдер: OpenAI-compatible HTTP-клиент (по умолчанию DeepSeek: `https://api.deepseek.com`, модель `deepseek-v4-pro`).
- Ключ: `EVOLUTION_LLM_API_KEY` (или `DEEPSEEK_API_KEY`) в env/systemd; в git/логи не попадает.
- `thinking: { type: "disabled" }` для DeepSeek, чтобы reasoning не съедал бюджет до пустого ответа.
- Один worker одновременно; `max_iterations=6`, token budget из запроса или `llm.token_budget.per_analysis`, timeout из запроса или `llm.timeout_seconds`.
- LLM получает инструменты:
  - `query_logs`
  - `get_message_window`
  - `get_trace`
  - `get_turn_bundle`
  - `aggregate_logs`
  - `read_sql`
- Все результаты инструментов и evidence pack оборачиваются в `UNTRUSTED DATA` и проходят redaction.
- Отчёт сохраняется в `analysis_reports` (`report_type='investigation'`), поля `full_report`, `prompt`, `summary`, `recommendation`.
- `investigations` получает `status=completed`, `report_id`, `result_summary`, `tokens_used`; при ошибке — `failed` и `error_message`.
- Поддержан `POST /api/v1/investigations/:id/cancel`: queued → `cancelled`; running → `cancel_requested=1`, worker завершается со статусом `cancelled`.

## 3. Scope и evidence pack

Поддерживаемые `scope.kind`:

- `last_messages` — последние N сообщений беседы + события беседы;
- `last_window` — события за `from`/`to`;
- `turn` — `get_turn_bundle`;
- `trace` — `getTrace`;
- `error` — события по fingerprint;
- `all` — общий срез.

`context` и `budget` сохраняются в `investigations` (`context_json`, `budget_json`) и передаются в prompt.

## 4. API

- `POST /api/v1/investigations` — создаёт `queued`, принимает `trigger`, `question`, `scope`, `context`, `budget`.
- `GET /api/v1/investigations/:id` — отдаёт статус, `report_id`, `tokens_used`, `error_message`.
- `POST /api/v1/investigations/:id/cancel` — отмена.
- `GET /api/v1/reports/:id` — полный отчёт.

## 5. Конфигурация

```yaml
llm:
  enabled: true
  investigation_enabled: true
  provider: deepseek
  base_url: https://api.deepseek.com
  model: deepseek-v4-pro
  timeout_seconds: 120
  max_iterations: 6
  token_budget:
    per_analysis: 8000
```

Env:
- `EVOLUTION_LLM_API_KEY`
- `EVOLUTION_LLM_BASE_URL` (опционально)
- `EVOLUTION_LLM_MODEL` (опционально)
- `EVOLUTION_LLM_TIMEOUT_SECONDS` (опционально)

## 6. Проверки

- `tests/investigation.test.ts`:
  - mock LLM делает tool call `query_logs`, затем возвращает отчёт;
  - `investigations.status=completed`, `report_id` заполнен, `tokens_used` суммируется;
  - report и prompt сохранены;
  - `llm_not_configured` помечает investigation `failed`;
  - отмена queued/running работает.
- На проде: создать investigation через API, дождаться `completed`, прочитать отчёт; проверить `tokens_used` и `analysis_status`.

## 7. Что не входит

- автоматический запуск по ошибке и инструменты `evolution_*` в Грише — это пункт 07;
- запись в код Гриши, merge, деплой;
- векторная БД.
