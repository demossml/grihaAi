# Backend baseline (Platform 2027)

Дата: 2026-12-31 · Скрипт: `npm run bench:baseline` → `docs/backend-baseline.json`.

## Что снимается
- gzip-размеры PWA-бандлов (`apps/secretary/dist/*`), если собраны;
- Zod-микробенч (`scripts/bench-zod.mjs`): `schema.parse` vs `schema.compile()`;
- `/metrics`, если задан `GRIHA_METRICS_URL` (и `GRIHA_METRICS_KEY` при защите).

## Новые метрики в `/metrics` (Platform 2027)
`griha_turn_duration_seconds`, `griha_turn_cancel_seconds`, `griha_turn_cancel_late_total`,
`griha_provider_request_duration_seconds`, `griha_validation_duration_seconds`,
`griha_sse_slow_consumers`, `griha_sse_dropped_total`, `griha_sqlite_write_seconds`,
`griha_sqlite_busy_total`, `griha_queue_depth`.
Источник: `apps/api/src/app/observability/metrics.ts` (`platformMetrics`), вывод добавляется в `GET /metrics`.

## Env-переменные
| Переменная | Default | Смысл |
|---|---|---|
| `GRIHA_HTTP_POOL_CONNECTIONS` | 8 | соединений на хост провайдера |
| `GRIHA_HTTP_POOL_TIMEOUT_MS` | 30000 | keep-alive timeout |
| `GRIHA_HTTP_POOL_HEADERS_TIMEOUT_MS` | 30000 | headers timeout |
| `GRIHA_ZOD_COMPILE` | 1 | компилированные схемы (0 — выключить) |
| `GRIHA_SSE_MAX_QUEUE` | 1000 | максимум событий в очереди клиента |
| `GRIHA_SSE_SLOW_MS` | 10000 | порог отключения медленного клиента |
| `GRIHA_OTEL` | 0 | OTel-трейсы (1 — включить) |
| `GRIHA_COEP` | 0 | COOP/COEP заголовки |

## Замечание по Zod compile
В zod 4.6.7, установленном в репо, `schema.compile` на уровне инстанса схемы не обнаружен
(`scripts/bench-zod.mjs` печатает только ветку `parse`). `SchemaRegistry` (`apps/api/src/app/validation.ts`)
корректно работает в обоих режимах: если у схемы есть `.compile()` — использует его, иначе обычный
`parse`; при исключении compile — тихий фолбэк. Включение компиляции на роутах — следующий шаг
после появления API у схем (либо через `z.compile`, если он подходит под контракт).
