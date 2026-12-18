# 06. ACP-адаптер для внешних coding-агентов (опционально)

## Цель
Позволить Грише при необходимости вызывать внешние coding-агенты (Claude Code, Codex, OpenCode и др.) через ACP-подобный контракт, как T3 Code, но **не как ядро секретаря**. Это отдельный skill `coding`, включаемый флагом.

## Текущее состояние
- В Griha уже есть `runtime/providers/harness-adapter.ts`, `runtime/delegation`, `runtime/toolsets`, `apps/api/src/routes/peers.ts`.
- Основной провайдер по умолчанию DeepSeek; внешние runners не подключены.

## Подпункты и решения

### 6.1. Границы
- `coding` skill активируется явно командой/запросом «напиши код/исправь репозиторий» или через tool.
- Никакого доступа к домашним файлам/секретам по умолчанию; только sandbox workspace.
- Пользователь заранее выбирает `workspaceId`/папку; approvals на запись/команды.

### 6.2. ACP client adapter
```ts
interface AcpSession {
  id: string;
  start(input: { provider: "claude-code"|"codex"|"opencode"|string; cwd: string; prompt: string; mode: PermissionMode }): Promise<void>;
  send(input: { sessionId: string; prompt: string }): AsyncIterable<AcpEvent>;
  cancel(sessionId: string): Promise<void>;
  close(sessionId: string): Promise<void>;
}
```
- Запуск процесса через `child_process.spawn` с ограниченным env (без API-ключей Гриши), cwd=sandbox, timeout.
- Парсинг JSON-RPC/NDJSON-событий; маппинг в наши `turn_events`: `tool.started`, `message.delta`, `approval.required`, `done`.
- Хранение сессий в `acp_sessions` (id, provider, cwd, status, lastEventSeq).

### 6.3. Workspace/sandbox
- Отдельная папка на задачу (например `/data/workspaces/<taskId>`), копия/клон репозитория.
- Ограничения: лимит CPU/памяти/времени, запрет сети по умолчанию (кроме явно разрешённого), запрет чтения вне workspace.
- В будущем - контейнер/Podman; сейчас - dry-run и approvals на команды.
- Никаких авто-коммитов/пушей без approve; в будущем - worktrees (см. 14).

### 6.4. Permission/approval mapping
- `read` файлов - auto в `auto_safe`.
- запись файлов/запуск команд/сеть/публикация - approval по T3-режимам (03).
- Модель не получает доступ к секретам окружения; allowlist env.

### 6.5. Tool/UI
- Tool `coding_run`: `{provider?, workspaceId, task, mode}` -> создаёт turn/session; возвращает `events`/ссылку на timeline.
- PWA: timeline с diff/артефактами (в базовой версии - текстовые события и ссылки на файлы), кнопки approve/cancel.
- В Telegram: краткий статус + ссылка на PWA timeline.

## Файлы
- `packages/acp/` (новый) или `apps/agent/src/runtime/acp/`.
- `apps/api/src/app/acp/routes.ts` (или в worker).
- `packages/secretary-data/src/store.ts` - `acp_sessions`.
- `apps/secretary/src/app.ts` - coding timeline.

## Оптимизация
- Не держать процесс агента дольше задачи; idle timeout/kill process group.
- Стримить NDJSON по мере чтения; не буферизовать всё.
- Переиспользовать workspace между follow-up сообщениями.

## Тестирование
- Fake ACP binary/скрипт, выдающий NDJSON: проверка маппинга событий, cancel, timeout.
- Sandbox: попытка выйти за cwd/прочитать env ключ - запрещена.
- Approval: команда/запись требуют approve в strict; publish/commit запрещены без approve.
- Broken process/exit code -> turn.failed с понятной ошибкой.

## Критерии приёмки
- Skill `coding` не влияет на обычный чат/секретаря.
- Внешний процесс изолирован, события идут в общий timeline.
- Нет утечки ключей/файлов вне workspace; все опасные действия требуют approve.
