# Remote executor (U22)

Удалённый исполнитель подключается к API Гриши как доверенный owner-узел и забирает задания сам (pull), без входящего shell-порта.

## Поток

1. Owner регистрирует executor: `POST /api/app/acp/remote-executors` (capability `acp.manage`). Ответ содержит `token` один раз; в БД хранится только SHA-256 token hash.
2. Owner ставит задание: `POST /api/app/acp/remote-executors/:id/jobs` с `{ command, args?, cwd?, timeoutMs? }`.
3. Script `npm run remote-executor` с env `GRIHA_REMOTE_EXECUTOR_ID`, `GRIHA_REMOTE_EXECUTOR_TOKEN`, `GRIHA_API_URL`, `GRIHA_REMOTE_WORKSPACE_ROOT` периодически вызывает `POST /api/app/acp/executor/claim` (Bearer token), исполняет команду через `@griha/runtime` в sandbox policy `workspace_write` и отправляет результат в `POST /api/app/acp/executor/jobs/:id/result`.
4. Heartbeat: `POST /api/app/acp/executor/heartbeat`.

## Ограничения

- Команда не идёт через shell; `command` и `args` передаются в RuntimeManager как argv.
- `cwd` должен находиться внутри `GRIHA_REMOTE_WORKSPACE_ROOT`; network по умолчанию `deny`.
- Для работы без доступного sandbox backend owner может задать `GRIHA_SANDBOX_ALLOW_HOST=1` (не рекомендуется для production).
- Executor token — секрет; хранить в secret store, ротировать перевыпуском executor.
