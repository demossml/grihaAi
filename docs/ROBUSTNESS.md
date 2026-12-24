# Robustness & Operations

## Turn/worker resilience

- Turns имеют lease (`lease_until`, `worker_id`), stale turns/jobs переочередиваются (`requeueStaleTurns`, `requeueStaleJobs`).
- Provider retries ограничены; budget reservations не дают уйти за дневной/часовой лимит.
- `runTurnLoop` блокирует повторный одинаковый tool-call после 2 попыток (`repeated_tool_call_blocked`), чтобы модель не зацикливалась.
- Turn/approval/expiry: просроченные approvals завершают waiting turn как failed, а не оставляют его навсегда.
- SSE reconnect/дедупликация событий; PWA использует `@griha/client-runtime` с cache/reconnect.

## Workflow resilience

- Состояние (`state_json`, `_stepIndex`, `wait_until`, pending approval) сохраняется в `workflow_runs`.
- `wait_signal` переводит run в `waiting_signal`, сигнал потребляется через `consumeWorkflowSignal`.
- `approval`-шаг сохраняет `approvalId` в state и продолжает после approve.
- `delay` сохраняет `wait_until`; worker поднимает run после времени задержки.
- Ограничение: один worker без lease-аренды между инстансами.

## Ошибки и секреты

- Ошибки инструментов возвращаются модели как structured result `{ ok:false, error, ... }`, а не ломают turn.
- Секреты не выводятся в tool args/logs; для исходящих сообщений и заметок используется redaction.
- Внешние результаты (web/http/calendar/knowledge) проходят prompt-injection boundary.
- В `host_exec` не передаётся `process.env`; используется allowlist переменных (`sanitizeHostEnv`).

## Backups и деплой

- `deploy/update-safe.sh` делает snapshot/backup, `npm ci`, build, рестарт и проверку `/ready`.
- Не делайте ручной `git pull` перед `update-safe.sh`, если нужен корректный previous SHA в backup metadata.
- `/ready` проверяет config/storage/worker/queue/provider; `vectorIndex` не проверяется, так как векторной памяти больше нет.
- Для восстановления используйте backup из `~/grihaAi/.state/update/backup-*` и `deploy/update-safe.sh` / ручной restore по backup metadata.

## Проверки

```bash
npm run build
npm run typecheck
npm run lint
npm test
bash scripts/doc-check.sh
```
