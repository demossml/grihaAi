# 06 — W4: UX диалога (G5-19…G5-26)

---

## G5-19 — Fork чата + temporary chat (6 SP)

**Разрешено менять:** `apps/api/src/routes/app/chat.ts`, `packages/secretary-data/src/store.ts`, `apps/secretary/src/screens/thread.ts`, `apps/secretary/src/screens/rooms.ts`, `apps/secretary/src/events/*`.
**Создать:** `apps/api/src/temporary-fork.test.ts`, UI-тесты в `apps/secretary/src/screens/thread.test.ts` (дополнить существующий файл — это разрешено явно).

**Контракт:**
1. DDL: `conversations` += `forked_from TEXT`, `forked_from_message TEXT`, `ephemeral INTEGER NOT NULL DEFAULT 0`, `expires_at TEXT` (через `ensureColumn`). Проверить, что `rowToConversation`/селекты не падают на новых колонках.
2. `POST /chat/:id/fork` body `{messageId?: string}`:
   - доступ: пользователь имеет доступ к исходному чату; иначе 404 `conversation_not_found`.
   - создаёт новую conversation (тот же tenant, userId = текущий, channel = исходный, title = `${исходный.title} (ветка)`), копирует сообщения до `messageId` включительно (если не передан — все, но не более 200 последних); сохраняет `forked_from`, `forked_from_message`.
   - НЕ копирует: память, автоматизации, файлы, артефакты, настройки? — настройки `permissionMode` копировать (D7-консистентность), остальное — нет.
   - ответ `{ok:true, conversation}`.
3. `POST /chat/temporary` → создаёт conversation `ephemeral=1`, `expires_at = now + 24h`, title «Временный чат»; ответ `{ok:true, conversation}`; audit `chat.temporary.created`? — не обязательно, но допустимо.
4. Ограничения для ephemeral:
   - `POST /memory` с `conversationId` ephemeral → 400 `ephemeral_conversation_forbidden` (или игнорировать? — принять 400).
   - Авто-запись памяти в ходе ephemeral-чата запрещена (проверка в worker перед `addMemory`).
   - `POST /automations` с conversationId ephemeral → 400.
   - Создание subagent/turn с `ephemeral` — запретить спавн субагентов (там, где создаются subagents, проверить ephemeral).
   - В `GET /chat` ephemeral-чаты показывать владельцу; истечение: при чтении/листинге чат с `expires_at < now` не возвращается (или помечается archived — выбрать: **не возвращается**, а job cleanup удаляет через retention). Job: `store.purgeExpiredEphemeralConversations(now)` вызывается в существующем due-processing; soft/hard — hard delete сообщений/чата (D8 допускает).
5. UI:
   - меню сообщения «Ответвить отсюда» → `POST /chat/:id/fork {messageId}` → переход в новый чат.
   - кнопка «Временный чат» в списке чатов → `POST /chat/temporary`.
   - бейдж «Временный» в шапке; предупреждение при создании: «Чат не сохранит историю и не запишет память. Инструменты всё равно могут изменять файлы.»
   - для ephemeral скрыть/запретить создание автоматизаций.

**Тесты `apps/api/src/temporary-fork.test.ts`:**
- `it("forks conversation up to message")`
- `it("fork does not copy memory or automations")`
- `it("creates temporary conversation with 24h expiry")`
- `it("blocks memory write in temporary conversation")`
- `it("blocks automation creation for temporary conversation")`
- `it("hides expired temporary conversations")`
- `it("is access-checked")`

**Запрещено:** менять существующий `DELETE /chat/:id`, менять формат существующих сообщений.

---

## G5-20 — Bulk-архив stale 7d + undo (4 SP)

**Разрешено менять:** `apps/api/src/routes/app/chat.ts`, `packages/secretary-data/src/store.ts`, `apps/secretary/src/screens/rooms.ts`, `apps/secretary/src/events/*`. **Создать:** `apps/api/src/bulk-archive.test.ts`.

**Контракт:**
1. DDL: `conversations.deleted_at TEXT` (soft delete). Все выборки чатов исключают `deleted_at IS NOT NULL` (найти `listConversations` и аналогичные — обновить SQL; закрепить тестом).
2. `POST /chat/bulk` body `{ids: string[], action: "archive"|"unarchive"|"delete"|"restore"}`:
   - `ids` 1..50, иначе 400; чужие ids игнорируются/403? — **403 `conversation_forbidden`** если хоть один чужой (атомарно, ничего не менять).
   - `delete` → soft (`deleted_at=now`), `restore` → снять `deleted_at`; `archive/unarchive` — существующее поле `archived` (или аналог; найти). audit `chat.bulk`.
   - ответ `{ok:true, updated: n}`.
3. `GET /chat/bulk/stale?days=7` → список archived-кандидатов (обновлённых >7 дней назад), максимум 50.
4. UI: режим выбора в списке чатов с чекбоксами; кнопка «Выбрать неактивные 7д»; действия Архив/Удалить; toast с Undo (8 сек) → `POST /chat/bulk {action:"unarchive"|"restore"}`.

**Тесты:**
- `it("soft-deletes own conversations")`
- `it("rejects more than 50 ids")`
- `it("forbids foreign ids atomically")`
- `it("restores deleted conversations")`
- `it("returns stale conversations older than 7 days")`

**Запрещено:** менять retention-логику, физически удалять при bulk.

---

## G5-21 — Очередь: `collect`-дебаунс + «Send now» (5 SP)

**Разрешено менять:** `apps/api/src/routes/app/chat.ts`, `packages/core/src/turn-orchestrator.ts`, `packages/secretary-data/src/store.ts` (если queue хранит режим), `apps/secretary/src/ui/composer-parts.ts`, `apps/secretary/src/events/*`.
**Создать:** `apps/api/src/queue-modes.test.ts`; дополнить `apps/secretary/src/ui/composer-parts.test.ts` (явно разрешено).

**Контракт:**
1. `mode` enum в `POST /chat/:id/messages` (и в `POST /messages`): добавить `"collect"` и `"followup"` к существующим (`normal|queue|steer|interrupt|...`). Существующие значения не менять.
2. `collect`: сообщения, пришедшие пока активен turn, складываются в очередь; после завершения turn выждать `COLLECT_DEBOUNCE_MS = 1500` (константа, экспортируется) и объединить все накопленные пользовательские сообщения в один следующий turn (склейка через "\n\n"). Новые сообщения в окне дебаунса продлевают окно? — **нет, окно фиксированное от первого сообщения** (закрепить тестом).
3. `followup`: сообщения выполняются по одному (как queue), без склейки.
4. `POST /chat/turns/:turnId/send-now` — если у активного turn есть ожидающее steer/очередь сообщение — немедленно применить его (эквивалент `applyPendingSteering`), вернуть `{ok:true, applied: true|false}`.
5. UI: в композере, если ответ ещё идёт — плашка «В очереди: N» + кнопка «Отправить сейчас» (data-action `queue-send-now`); настройка режима по умолчанию в настройках чата (значения normal/collect/followup).
6. Существующие режимы/тесты `steer/queue/interrupt` не меняются.

**Тесты:**
- `it("collect merges queued messages after debounce")` (fake timers)
- `it("followup processes queued messages one by one")`
- `it("send-now applies pending steering immediately")`
- `it("steer still works as before")` — регресс.

**Запрещено:** менять `applyPendingSteering` контракт, менять лимиты turn policy.

---

## G5-22 — Progress card persist + ARIA (4 SP)

**Разрешено менять:** `apps/api/src/routes/app/progress.ts`, `packages/secretary-data/src/store.ts`, `packages/tool-catalog/src/*`, `apps/secretary/src/screens/thread.ts`, `apps/secretary/src/ui/transcript-parts.ts`, `apps/secretary/src/events/*`.
**Создать:** `apps/api/src/progress-card.test.ts`.

**Контракт:**
1. DDL: `progress_cards(id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, conversation_id TEXT NOT NULL, turn_id TEXT NOT NULL, plan_json TEXT NOT NULL DEFAULT '[]', markdown TEXT, updated_at TEXT NOT NULL, updated_by TEXT)`, индекс `(tenant_id, conversation_id, updated_at)`, индекс `(tenant_id, turn_id)`.
2. Инструмент `progress_card` в `tool-catalog`: args `{plan?: Array<{step: string, status: "pending"|"in_progress"|"completed"}>, markdown?: string}`, `step` ≤ 200, `plan` ≤ 20, `markdown` ≤ 4000, минимум одно поле; вызов заменяет всю карточку для текущего turn (`turnId` из контекста выполнения). Если вызван субагентом — ошибка `progress_card_forbidden` (найти в контексте признак субагента; если его нет — BLOCKED).
3. `GET /progress/cards?conversationId=` → карточки этой conversation (последние 20, newest first) `{ok:true, cards}`; `GET /progress` (существующий) не менять.
4. UI: в transcript для ассистентского turn рендерить карточку: шаги с чек-иконками и `role="progressbar"` `aria-valuenow` = % completed / total, `aria-valuemin=0`, `aria-valuemax=total` (если plan не пуст), markdown как текст (экранировать). После реконнекта подтягивается по API (при загрузке сообщений/чата).

**Тесты:**
- `it("stores and replaces a progress card for a turn")`
- `it("forbids sub-agent progress card")`
- `it("lists cards by conversation with tenant check")`
- `it("renders aria progressbar")` (UI test в `transcript-parts.test.ts`/`thread.test.ts`)

**Запрещено:** менять существующий `GET /progress`, вводить новые поля в сообщения.

---

## G5-23 — @-упоминания и контекстные режимы (5 SP)

**Разрешено менять:** `apps/api/src/routes/app/chat.ts`, `packages/core/src/*` (контекст), `apps/secretary/src/screens/thread.ts`, `apps/secretary/src/events/*`, `apps/api/src/app/turns/context-builder.ts`, `packages/secretary-data/src/store.ts` (если режим хранится).
**Создать:** `apps/api/src/chat-context-modes.test.ts`.

**Контракт:**
1. `contextMode ∈ "default"|"notes"|"general"|"online"|"code"`, default `"default"`. Хранить в turn (колонка `context_mode` через `ensureColumn` на `turns`, default `"default"`).
2. Парсинг: если сообщение начинается с `/notes `, `/general `, `/online `, `/code ` — снять префикс из текста пользователя и выставить `contextMode` (в `POST /chat/:id/messages` и в Telegram-обработчике, если он использует тот же роут; если у Telegram свой путь — не трогать, только API/PWA).
   - неизвестный `/xxx` — не трогать (это существующие команды `/task`, `/remind` и т.п.). Обрабатывать только 4 известных.
3. Семантика в `context-builder.ts`:
   - `notes`: не подключать онлайн-поиск/веб (если он есть в prompt/плане) — исключить web-tools из доступных инструментов на этот turn; память и знания — да.
   - `general`: не подключать recall памяти/знаний (memoryText пуст, knowledge не искать).
   - `online`: разрешить web-инструменты (как default, но явно; если web уже default — только пометить в prompt-заметке «Пользователь просит искать онлайн»).
   - `code`: включить инструмент исполнения кода, если он выключен политикой? — нет; только пометить в prompt-заметке «Пользователь просит выполнить код» (не менять политику).
   **Не менять** существующую логику планировщика инструментов; для notes/general — маскировать только то, что перечислено.
4. `@`-упоминания: в `POST /chat/:id/messages` текст может содержать `@chat:<id>` (или `@room:<id>` для комнат). Сервер проверяет доступ; если доступа нет — 403 `mention_forbidden`; создаёт событие/уведомление упомянутой комнате (`store.appendEvent`/`createNotification` — по существующему механизму уведомлений; найти и использовать) и добавляет в prompt-контекст строку `Упомянут чат: <id> (<title>)`.
5. UI: в slash-panel добавить 4 новые подсказки; чип режима рядом с композером (`data-mode`), сброс после отправки.

**Тесты:**
- `it("parses /notes prefix and strips it from message text")`
- `it("notes mode removes web tools")`
- `it("general mode excludes memory recall")`
- `it("unknown slash command is left untouched")`
- `it("mention of an accessible chat is allowed")`
- `it("mention of a foreign chat is forbidden")`

**Запрещено:** ломать существующие slash-команды, менять Telegram-парсер без теста.

---

## G5-24 — Источники под ответом (2 SP)

**Разрешено менять:** `apps/secretary/src/ui/transcript-parts.ts`, `apps/secretary/src/screens/thread.ts`. **Создать:** дополнить `apps/secretary/src/ui/transcript-parts.test.ts` (разрешено).

**Контракт:** для сообщения с `citations` (из G5-06) рендерить блок `<details class="sources"><summary>Источники (N)</summary><ul>...` с чипами `data-action="open-source" data-id=<id>`; текст превью ≤ 80 символов, экранировать; если citations пуст/нет — блок не рендерится; клик — существующее действие открытия источника (если для сообщений нет — открыть memory source по `/memory/:id/source` в новой вкладке/модалке; **не изобретать**: использовать существующий `memory-source` обработчик).

**Тесты:** `it("renders sources block when citations present")`, `it("renders nothing without citations")`, `it("escapes citation text")`.

**Запрещено:** менять формат сообщений API.

---

## G5-25 — Shareable chat snapshot (5 SP)

**Разрешено менять:** `apps/api/src/app/index.ts` (регистрация публичного роута), `apps/api/src/routes/app/chat.ts` (создание/отзыв), `packages/secretary-data/src/store.ts`, `apps/secretary/src/screens/thread.ts`, `apps/secretary/src/events/rooms.ts`, `apps/secretary/src/screens/*` (управление ссылками). **Создать:** `apps/api/src/routes/share.ts` (публичный), `apps/api/src/chat-snapshot.test.ts`.

**Контракт (D13):**
1. DDL: `chat_snapshots(id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, tenant_id TEXT NOT NULL, conversation_id TEXT NOT NULL, created_by TEXT NOT NULL, upto_message_id TEXT, message_ids_json TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT, created_at TEXT NOT NULL)`.
2. `POST /chat/:id/shares` body `{uptoMessageId?: string, messageIds?: string[]}` (ровно одно из двух; если ничего — до последнего сообщения):
   - проверка доступа к чату; выбрать сообщения (только user/assistant, без системных); токен = `randomBytes(16).toString("hex")` (32 hex); `expires_at = now + 7d`; ответ `{ok:true, share:{id, token, url:"/s/<token>", expiresAt}}`; audit `chat.shared`.
   - Запрещено включать сообщения, созданные после `uptoMessageId`.
3. `GET /s/:token` — **публичный** (без auth middleware, регистрировать отдельно от `/app` и `/api`): отдаёт HTML (простой, с `<meta name="robots" content="noindex">`, CSP `default-src 'none'; style-src 'unsafe-inline'`) со списком сообщений снимка + временем; при revoked/expired/неизвестном — 404 (без деталей); не отдаёт id пользователей/tenant; заголовок `Cache-Control: no-store`.
4. `DELETE /chat/:id/shares/:shareId` — revoke (проверка владельца/tenant), audit `chat.share.revoked`.
5. `GET /chat/:id/shares` — список активных ссылок.
6. UI: в меню «Поделиться» добавить пункт «Публичная ссылка-снимок» (существующий invite-пункт не убирать); после создания — копирование URL; экран/список ссылок с «Отозвать».

**Тесты `apps/api/src/chat-snapshot.test.ts`:**
- `it("creates snapshot and returns public URL")`
- `it("serves snapshot without auth")`
- `it("does not include messages after the cutoff")`
- `it("returns 404 after revoke")`
- `it("returns 404 after expiry")`
- `it("is tenant-scoped for create/revoke")`
- `it("includes noindex header/meta")`

**Запрещено:** трогать `invites`, отдавать снимок через `/app/*`, включать системные сообщения.

---

## G5-26 — Usage и file graph в run-detail (4 SP)

**Разрешено менять:** `apps/secretary/src/screens/run-detail.ts`, `apps/api/src/routes/app/observability.ts`, `apps/api/src/routes/app/runs.ts` (если нужен), `packages/secretary-data/src/store.ts` (только чтение/агрегация). **Создать:** дополнить `apps/secretary/src/screens/run-detail` тест (если нет — `run-detail.test.ts`).

**Контракт:**
1. `GET /runs/:id` (или существующий роут run-detail; найти) дополнительно возвращает `usage: {calls, inputTokens, outputTokens, cacheHitTokens, cacheHitRate, totalCostUsd, avgLatencyMs}` (если уже есть — не дублировать, использовать) и `filesTouched: [{path, ops: ["read"|"write"]}]` (из существующих tool-событий/трейсов; если данных нет — пустой массив, не выдумывать).
2. UI run-detail: таблица usage по run (и по шагам, если есть spans), блок «Файлы» со списком; пустые состояния «нет данных»; суммы форматировать (существующие хелперы `fmtDate`/аналог; не вводить новую библиотеку).
3. Секреты/токены в UI не выводить (использовать существующее маскирование, если есть).

**Тесты:** `it("renders usage table")`, `it("renders files list")`, `it("renders empty states")`.

**Запрещено:** менять формат существующих полей run-detail, добавлять новые таблицы.

**Приёмка W4:** все тесты зелёные, `typecheck`, полный `npm test` по затронутым пакетам.
