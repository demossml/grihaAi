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
| `cli_tool_config` | Сохранить `secret:NAME`/несекретные значения | нет |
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
- Скачивание разрешено только с доменов GitHub/npm; редирект на неизвестный хост отклоняется (`cli_download_untrusted_host`).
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
- Перед вызовом проверяется SHA-256 бинаря; подмена после установки → `cli_binary_tampered`.
- Версия привязана к `host_id` (`runtime-id` + platform + arch + libc + CLI_ROOT). Если инструмент установлен на другом runtime/хосте → `cli_host_mismatch`.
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
- `config`: `key`, `env` (`[A-Z_][A-Z0-9_]*`), `secretRef` (`secret:NAME`) или `value`; обязательные ключи без значения дают `cli_config_missing`.

## Безопасность и ограничения

- Установка и регистрация — только owner-only; device scopes: lifecycle → `host:install`, вызов CLI → `host:exec`, чтение списка/описания → `host:read`.
- Approval привязан к `planHash` (установка/обновление) и `manifestHash` (регистрация). Изменение плана или манифеста после approval отклоняется.
- Дочерний процесс получает не `process.env`, а минимальный набор PATH/USER/LANG/TZ + изолированные HOME/XDG/TMPDIR + только объявленные в манифесте env-переменные. Секреты резолвятся из `app_secrets` по `secretRef`, маскируются в stdout/stderr (`[redacted]`) и не попадают в audit/промпт.
- Таймаут убивает всю process group; лимиты вывода и размера файлов; артефакты возвращаются списком путей и размеров, содержимое в контекст не загружается.
- Установленный бинарь всё ещё исполняется с правами OS-пользователя Гриши (в контейнере — uid `griha`). v1 не запускает сборку из исходников, не использует `sudo`/глобальный PATH, не поддерживает интерактивный TTY и не даёт гарантии сетевой/файловой изоляции — это задача следующего sandbox-слоя (`runsc`/контейнер/отдельный пользователь).
- Telegram v1 использует `cli_tool_call` + `approval_required` (каждый вызов требует approval); динамические direct-tools доступны в PWA.

## Хранилище

Таблицы в `secretary.sqlite`:
- `cli_install_plans` — immutable `plan_json`, `plan_hash`, `manifest_hash`, статус, TTL, ошибка;
- `cli_apps` — приложение, активная версия, `enabled`, `config_json`, `host_id`;
- `cli_app_versions` — установленные версии, `install_dir`, `binary_relpath`, `binary_sha256`, `manifest_json`, `manifest_hash`, статус (`staged|active|previous|removed`).

Операции установки/вызова дополнительно пишутся в `host_operations` (`cli_install`, `cli_update`, `cli_exec`) и `audit_events` (`cli.*`).

## HTTP API

Все маршруты под `/api/app/cli-tools`, требуют capability `remote.control` и owner-роль; device scopes проверяются middleware. Операции `apply`, `register`, `rollback`, `remove`, `enable`, `invoke` требуют `approvalId` ранее одобренного approval-запроса; `prepare`, `update` (только план), `config` и `disable` approval не требуют.

- `GET /` — список CLI и действий.
- `POST /plans` — `{url, ref?}` → план.
- `GET /plans/:id` — сводка плана.
- `POST /plans/:id/apply` — `{approvalId, allowUnverified?}`.
- `GET /apps/:app` — описание.
- `POST /apps/:app/register` — `{manifest, manifestHash?, approvalId}`.
- `PUT /apps/:app/config` — `{config}`.
- `POST /apps/:app/update` — подготовить план обновления.
- `POST /apps/:app/rollback` — `{approvalId}`.
- `DELETE /apps/:app` — `{approvalId}`.
- `POST /apps/:app/enable` — `{approvalId}`; `POST /apps/:app/disable`.
- `POST /invoke` — `{app, action, args, approvalId}`.

## Проверки

- `packages/cli-tools/src/*.test.ts`: манифест/argv/инъекции, safe tar/zip, резолвинг GitHub/npm, checksum/SRI, лимиты.
- `apps/api/src/app/tools/cli-tools.test.ts`: install → inspect → register → invoke, секреты и redaction, tamper detection, checksum mismatch, plan hash mismatch, отсутствие checksum, update/rollback, host mismatch.
- `apps/api/src/cli-context.test.ts` и `packages/decision-core/src/cli.test.ts`: dynamic tools в PWA-контексте и decision-router.
- `apps/api/src/cli-worker.test.ts`: prepare через модель, approval gate на apply, установка из worker.
- `apps/api/src/app/auth/permissions.test.ts`, `packages/core/src/host-policy.test.ts`, `apps/agent/tests/unit/security-capabilities.test.ts`: scopes, protected paths, capability mapping.
