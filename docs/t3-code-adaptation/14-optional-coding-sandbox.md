# 14. Опционально: coding worktrees, sandbox, diff/PR

## Цель
Если Грише понадобятся задачи разработки (не секретарь): как в T3 Code - изолированные worktrees/песочницы, изменения файлов, diff, терминал, PR/issue. **Не входит в MVP; отдельный `coding` skill/модуль.**

## Когда включать
- Пользователь явно просит «исправь код / создай PR / запусти тесты».
- Есть настроенное sandbox-окружение и approval на запись/сеть.
- DeepSeek-провайдерger или ACP-агент выбран для coding-задачи.

## Подпункты и решения

### 14.1. Workspace и sandbox
- Один task = один workspace (`/data/workspaces/<taskId>`); клонирование репозитория из allowlist URL.
- Контейнер/Podman (или отдельный пользователь/namespace) с ограничениями CPU/RAM/диска/времени; сеть off по умолчанию.
- Запрет доступа к `/data`, ключам, home; только workspace.
- Cleanup/retention: удаление по TTL/после закрытия задачи, артефакты - по правилам.

### 14.2. Worktree модель
- Если локальный репозиторий: отдельный git worktree/branch на task; базовый commit фиксируется.
- Если remote: clone/fetch в workspace; push только после approve и в разрешённую ветку.
- Никогда не работать в основном рабочем дереве пользователя.

### 14.3. Инструменты coding
- `coding_workspace_create`, `coding_read`, `coding_write`, `coding_patch` (diff), `coding_shell` (approve/allowlist), `coding_test`, `coding_git_status/diff/commit`, `coding_pr_create`.
- Все write/shell/network инструменты требуют capability `tools.write`/`tools.external_send` и approval по режиму (03).
- Артефакты diff отдаются в timeline PWA; PR/issue - через интеграцию (GitHub и т.п.).

### 14.4. Diff/PR UI
- PWA: карточка diff (add/del подсветка), список файлов, кнопки approve/reject/apply, ссылка на PR.
- Telegram: краткий статус + ссылка на PWA timeline; большие diff не отправлять в чат.

### 14.5. Безопасность
- Prompt injection из репозитория/README не может расширять права/вызывать approve.
- Секреты не монтируются в sandbox; env allowlist.
- Лимит на размер изменений/файлов; запрет изменений вне workspace.
- Аудит всех shell/commit/push/PR действий.

## Файлы
- `packages/coding-sandbox/` (новый) или `apps/agent/src/runtime/coding/*`.
- `apps/api/src/routes/app/coding.ts`.
- `apps/secretary/src/app.ts` - diff/PR cards.
- `apps/agent/src/runtime/providers/harness-adapter.ts` - ACP интеграция (06).

## Тестирование
- Sandbox escape attempts (path traversal, env secret read, network) -> deny.
- Worktree isolation: изменения не попадают в основной checkout; cleanup.
- Approval: shell/write/push требуют approve; reject останавливает.
- E2E: создать workspace -> изменить файл -> diff -> approve -> commit/PR (mock GitHub).

## Критерии приёмки
- Coding-задачи изолированы и не влияют на секретаря/данные.
- Ни одно изменение/отправка не происходит без явного approve.
- Diff и результат видны в PWA timeline.
