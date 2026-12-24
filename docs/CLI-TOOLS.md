# CLI-инструменты

Гриша умеет устанавливать CLI-приложения из GitHub Releases и npm и превращать их в инструменты модели. Установка и регистрация разделены: владелец отдельно разрешает исполнение кода (установку) и отдельно утверждает манифест действий, которые увидит модель.

Всё это доступно только **owner** в личном чате PWA/Telegram. Сотрудники и групповые чаты CLI не видят.

## Пользовательский сценарий

1. Пользователь отправляет ссылку и просит установить:
   `Установи https://github.com/acme/tool`.
2. Гриша вызывает `cli_install_prepare({url})`: разбирает GitHub URL, находит последний релиз (или указанный `ref`), выбирает asset под текущую платформу/архитектуру, проверяет checksum и возвращает `planId` + `planHash` + сводку.
3. Владелец подтверждает установку. Модель вызывает `cli_install_apply({planId, planHash})`; это high-risk tool и проходит обычный approval-flow PWA или `approval_required` в Telegram.
4. Установщик скачивает asset в `staging`, сверяет SHA-256/SRI, безопасно распаковывает, атомарно переносит версию в `CLI_ROOT/apps/<app>/<version>`, запускает `--version`/`--help` smoke-тест и сохраняет версию в `secretary.sqlite`.
5. Если для репозитория есть встроенный рецепт (`ytdlp`), манифест входит в план и инструменты включаются сразу. Для незнакомого репозитория:
   - `cli_tool_inspect({app})` (approval) запускает `--version`/`--help` и возвращает очищенный вывод;
   - модель предлагает манифест;
   - `cli_tool_register({app, manifest, manifestHash?})` (approval) валидирует и регистрирует действия.
6. После этого модель может вызывать динамические инструменты `cli_<app>_<action>` (PWA) или `cli_tool_call({app, action, args})` (Telegram).

## Инструменты

| Инструмент | Назначение | Approval |
|---|---|---|
| `cli_install_prepare` | Подготовить план установки/обновления | нет |
| `cli_install_apply` | Скачать, проверить, установить, smoke-тест | да |
| `cli_tools_list` | Список установленных CLI | нет |
| `cli_tool_describe` | Действия, параметры, конфигурация CLI | нет |
| `cli_tool_inspect` | Запуск `--version`/`--help` | да |
| `cli_tool_register` | Утвердить и включить манифест | да |
| `cli_tool_config` | Сохранить объявленный `secretRef`/несекретные значения | нет |
| `cli_tool_update` | Подготовить план обновления | нет |
| `cli_tool_rollback` | Переключиться на предыдущую версию | да |
| `cli_tool_remove` | Удалить CLI и отключить tools | да |
| `cli_tool_enable` / `cli_tool_disable` | Включить/отключить | enable — да |
| `cli_tool_call` | Вызов зарегистрированного действия по `app` + `action` | да |

Успешный `cli_tool_call`/динамический вызов возвращает: `ok`, `exitCode`, `stdout`, `stderr`, `stdoutTruncated`, `stderrTruncated`, `artifacts`, `durationMs`, `operationId`, а для `output.format = "json"` — `parsed`. Текст stdout/stderr санитизируется как недоверенный ввод (`tool-result`).

## Источники и проверка целостности

- **GitHub Releases**: `https://github.com/owner/repo`, `/releases/tag/<ref>`, `/tree/<ref>`. Asset выбирается по `platform`/`arch`/libc; source-архивы и package-инсталляторы отбрасываются. Если подходящих asset несколько с одинаковым score — возвращается `cli_asset_ambiguous` и список кандидатов.
- **npm**: `npm:<package>[@version]`. Скачивается registry tarball (без запуска lifecycle-скриптов), проверяется SRI integrity, исполняемый файл берётся из `package.json` `bin`.
- Checksum: `digest` asset из GitHub API → checksum-файл релиза (`checksums.txt`, `SHASUMS256.txt`, `*.sha256`) → npm `dist.integrity`. Если checksum отсутствует, `cli_install_apply` отказывает `cli_checksum_missing`; только явное `allowUnverified: true` (оно входит в approval-аргументы) разрешает установку.
- npm: заданная версия/тег (`npm:pkg@1.2.3`) резолвится строго, без fallback на `latest`; без версии используется `dist-tags.latest`, иначе семантически старшая версия.
- Скачивание разрешено только по HTTPS с доменов GitHub/npm; редиректы проверяются на каждом шаге, тело читается потоково с жёстким лимитом байт (`cli_download_too_large`).
- Для приватных репозиториев/лимитов можно сохранить `secret:GITHUB_TOKEN`; токен используется в заголовке GitHub API/asset download и не передаётся CLI.

## Файловая система и runtime

`CLI_ROOT` по умолчанию `<GRISH_AI_HOME>/cli` (в контейнере `/data/.grish-ai/cli`, локально `~/.grish-ai/cli`), переопределяется `GRIHA_CLI_ROOT`.

```
CLI_ROOT/
  staging/<planId>/          # временная загрузка/распаковка (удаляется)
  apps/<app>/<version>/      # бинарь и файлы версии
  config/<app>/              # изолированный HOME/XDG_CONFIG_HOME/XDG_CACHE_HOME/XDG_DATA_HOME
  runs/<operationId>/work|tmp
  runtime-id
```

- `CLI_ROOT` добавлен в protected paths для обычных `host_*`, `host_write_file` не может править установленные бинарники.
- Бинарь запускается только по абсолютному пути из активной версии; `shell: false`, `argv` собирается из манифеста.
- Перед `invoke`, `inspect`, `register`, `rollback` и `enable` проверяется SHA-256 бинаря; подмена после установки → `cli_binary_tampered`.
- Версия привязана к `host_id` (`runtime-id` + platform + arch + libc + CLI_ROOT). Мутации на другом runtime/хосте отклоняются `cli_host_mismatch`; descriptors в промпт/реестр попадают только для текущего host.
- Lifecycle: отключение сохраняется при update и rollback; удалённое приложение нельзя включить/регистрировать (`cli_app_removed`); при изменении контракта манифеста rollback переводит приложение в `awaiting_manifest` и требует повторный `cli_tool_register`; повторная установка уже существующей версии заменяет каталог безопасно (backup/restore) и переиспользует запись версии.
- Apply защищён per-slug lock (`cli_app_busy`) и атомарным claim плана; при ошибке после установки новая версия откатывается/чистится, stale staging/backup/`applying`-планы восстанавливаются.
- Отмена turn/HTTP/Telegram передаёт `AbortSignal` в дочерний процесс: process group убивается, результат `cli_cancelled` (отличается от `cli_timeout`).
- `--version`/`--help` и первый запуск после установки ловят отсутствие `noexec` (`cli_noexec`) и несовместимые зависимости.
- `GRIHA_CLI_LIBC` переопределяет определение libc; `GRIHA_RUNTIME_ID` переопределяет runtime id.

## Манифест

```json
{
  "schemaVersion": 1,
  "app": "fixture",
  "displayName": "Fixture",
  "config": [
    { "key": "token", "env": "FIXTURE_TOKEN", "secretRef": "secret:FIXTURE_TOKEN", "required": false }
  ],
  "actions": [
    {
      "name": "cli_fixture_echo",
      "description": "Echo a message.",
      "parameters": {
        "type": "object",
        "properties": { "message": { "type": "string", "maxLength": 100 } },
        "required": ["message"],
        "additionalProperties": false
      },
      "argv": [{ "param": "message", "positional": true, "after": "--" }],
      "cwd": "run",
      "risk": "low",
      "write": false,
      "requiresApproval": false,
      "timeoutMs": 10000,
      "output": { "format": "text", "maxBytes": 8192 }
    }
  ]
}
```

Ограничения валидатора:
- `app`: `[a-z0-9][a-z0-9_-]{1,23}`;
- имя tool: `cli_<app>_<action>`, только `[a-z0-9_-]`, ≤ 64 символов, без коллизий;
- 1..25 действий; `parameters` — `type: "object"`, только поддерживаемый subset JSON Schema (`string|number|integer|boolean|array`, `enum`, `format: uri`, `maxLength`, `minimum/maximum`, `items`, `minItems/maxItems`), `additionalProperties` обязан отсутствовать или быть `false`;
- `argv`: строковые литералы или токены `{param, option|positional, after?: "--", repeat?, map?, when?}`; неизвестные параметры, невалидные опции, NUL и позиционные значения с `-` без `--` отклоняются;
- `write: true`, `requiresApproval: true` или `risk: "high"` → итоговый risk `high`;
- `config`: `key`, `env` (`[A-Z_][A-Z0-9_]*`), `secretRef` (`secret:NAME`) **или** `value` (не одновременно); `secretRef` фиксируется манифестом — `cli_tool_config` не может подменить его на другой `secret:NAME` и не принимает `secret:` в обычных полях; обязательные ключи без значения/недоступного секрета дают `cli_config_missing`, что видно в `cli_tools_list`/`cli_tool_config`.
- `tool name`: запрещены зарезервированные префиксы `cli_install_`, `cli_tool_`, `cli_tools_`, коллизии с мета-инструментами и действиями других установленных CLI; при коллизии `cli_tool_name_collision`, динамический инструмент никогда не перезаписывает статический.

## Безопасность и ограничения

- Установка и регистрация — только owner-only; device scopes: lifecycle → `host:install`, вызов CLI → `host:exec`, чтение списка/описания → `host:read`.
- Approval привязан к `planHash` (установка/обновление) и `manifestHash` (регистрация). Изменение плана или манифеста после approval отклоняется.
- Дочерний процесс получает не `process.env`, а минимальный набор PATH/USER/LANG/TZ + изолированные HOME/XDG/TMPDIR + только объявленные в манифесте env-переменные. Секреты резолвятся из `app_secrets` только по объявленному в манифесте `secretRef`, маскируются в stdout/stderr (`[redacted]`, включая короткие) и не попадают в audit/промпт; audit аргументов хранит только типы/длины, без значений.
- Таймаут убивает всю process group; лимиты вывода и размера файлов; артефакты возвращаются списком путей и размеров, содержимое в контекст не загружается.
- Установленный бинарь всё ещё исполняется с правами OS-пользователя Гриши (в контейнере — uid `griha`). v1 не запускает сборку из исходников, не использует `sudo`/глобальный PATH, не поддерживает интерактивный TTY и не даёт гарантии сетевой/файловой изоляции — это задача следующего sandbox-слоя (`runsc`/контейнер/отдельный пользователь).
- Telegram v1 использует `cli_tool_call` + `approval_required` (каждый вызов требует approval); динамические direct-tools доступны только в PWA (descriptors помечены каналом `pwa`, Telegram не рекламирует недоступные имена).

## Хранилище

Таблицы в `secretary.sqlite`:
- `cli_install_plans` — immutable `plan_json`, `plan_hash`, `manifest_hash`, статус, TTL, ошибка;
- `cli_apps` — приложение, активная версия, `enabled`, `config_json`, `host_id`;
- `cli_app_versions` — установленные версии, `install_dir`, `binary_relpath`, `binary_sha256`, `manifest_json`, `manifest_hash`, статус (`staged|active|previous|removed`).

Операции установки/вызова дополнительно пишутся в `host_operations` (`cli_install`, `cli_update`, `cli_exec`) и `audit_events` (`cli.*`).

## HTTP API

Все маршруты под `/api/app/cli-tools`, требуют capability `remote.control` и owner-роль; device scopes проверяются middleware. Операции `apply`, `register`, `rollback`, `remove`, `enable`, `invoke` требуют `approvalId` ранее одобренного route-approval (создаётся через `POST /cli-tools/approvals`), причём проверяется точный `actionHash` payload: `apply` → `{planId, planHash, allowUnverified}`, `register` → `{app, manifestHash}`, `rollback/remove/enable` → `{app}`, `invoke` → `{app, action, args}`. Approval из чата с `turnId/toolCallId` для HTTP-маршрута не подходит. `prepare`, `update` (только план), `config` и `disable` approval не требуют.

- `GET /` — список CLI и действий.
- `POST /approvals` — `{toolName, payload}`: создать pending route-approval, привязанный к точному payload; одобряется через `/api/app/approvals/:id/decide`.
- `POST /plans` — `{url, ref?}` → план.
- `GET /plans/:id` — сводка плана.
- `POST /plans/:id/apply` — `{approvalId, allowUnverified?}` (approval payload `{planId, planHash}` + `allowUnverified: true` при необходимости).
- `GET /apps/:app` — описание.
- `POST /apps/:app/register` — `{manifest, approvalId}` (`manifestHash` вычисляется сервером и входит в approval payload).
- `PUT /apps/:app/config` — `{config}`.
- `POST /apps/:app/update` — подготовить план обновления.
- `POST /apps/:app/rollback` — `{approvalId}` (payload `{app}`).
- `DELETE /apps/:app` — `{approvalId}`.
- `POST /apps/:app/enable` — `{approvalId}`; `POST /apps/:app/disable`.
- `POST /invoke` — `{app, action, args, approvalId}`.

## Проверки

- `packages/cli-tools/src/*.test.ts`: манифест/argv/инъекции, safe tar/zip, резолвинг GitHub/npm, checksum/SRI, лимиты.
- `apps/api/src/app/tools/cli-tools.test.ts`: install → inspect → register → invoke, секреты и redaction, tamper detection, checksum mismatch, plan hash mismatch, отсутствие checksum, update/rollback, host mismatch, запрет secret rebinding, lifecycle disabled/removed, повторная установка версии, re-approval манифеста, коллизии имён.
- `apps/api/src/cli-context.test.ts` и `packages/decision-core/src/cli.test.ts`: dynamic tools в PWA-контексте и decision-router; динамический tool не перезаписывает статический meta-tool.
- `apps/api/src/cli-worker.test.ts`: prepare через модель, approval gate на apply, установка из worker.
- `apps/api/src/cli-routes.test.ts`: route-approval привязан к payload; approval из чата и payload mismatch отклоняются.
- `packages/cli-tools/src/executor.test.ts`: отмена убивает process group и возвращает `cli_cancelled`.
- `apps/api/src/app/auth/permissions.test.ts`, `packages/core/src/host-policy.test.ts`, `apps/agent/tests/unit/security-capabilities.test.ts`: scopes, protected paths, capability mapping.
