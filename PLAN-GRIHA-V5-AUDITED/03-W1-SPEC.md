# 03 — W1: Память (G5-01…G5-06)

Общие команды:
- `npm run test -w @griha/api -- --test-name-pattern "<pattern>"` если доступно; иначе `npx tsx --test apps/api/src/<file>.test.ts`
- `npm run test -w @griha/secretary-data`
- `npm run test -w @griha/secretary`
- `npm run typecheck`
Проверка типов точечно: `npx tsc --noEmit -p packages/secretary-core/tsconfig.json` (и аналогично для затронутых пакетов; если tsconfig нет — `npm run typecheck -w <pkg>`).

---

## G5-01 — Директивы памяти и supersede-in-place (5 SP)

**Цель:** директивы пользователя хранятся как императивы и заменяются по ключу.

**Разрешено менять:**
- `packages/secretary-core/src/index.ts` (тип `MemoryKind`, интерфейс `MemoryItem`)
- `packages/secretary-data/src/store.ts` (только методы memory + DDL в `ensureMemorySchema`/аналоге)
- `packages/secretary-data/src/memory-port.ts`
- `apps/api/src/routes/app/memory.ts` (Zod KINDS + обработчики)
- `apps/api/src/app/turns/context-builder.ts` (только блок сборки памяти)

**Создать:** `apps/api/src/memory-directive.test.ts`.

**Контракт:**
1. `MemoryKind` += `"directive"`. `MemoryItem` += `key?: string; supersededBy?: string; trust: "trusted"|"verified"|"unverified";` (trust вводится в G5-02; в G5-01 добавить только `key`/`supersededBy`, чтобы не конфликтовать — если G5-02 уже влит, использовать его тип).
2. DDL (идемпотентно, рядом с `CREATE TABLE IF NOT EXISTS memory_items`):
   - `ensureColumn("memory_items", "memory_key", "TEXT")`
   - `ensureColumn("memory_items", "superseded_by", "TEXT")`
   - индекс `CREATE INDEX IF NOT EXISTS idx_memory_directive ON memory_items(tenant_id, user_id, memory_key)`.
   Использовать существующий в `store.ts` механизм добавления колонок (найти `ensureColumn` и следовать ему; если функции нет — добавить приватный метод строго по образцу `PRAGMA table_info`).
3. `addMemory` принимает новые опциональные поля `key?: string`, `supersededBy?: string`; `rowToMemory` читает `memory_key` → `key`, `superseded_by` → `supersededBy`.
4. Нормализация ключа: `key.trim().toLowerCase().replace(/\s+/g, " ")`; пустая строка → `undefined`.
5. Логика в `addMemory` (только если `kind === "directive"` и `key` задан):
   - Внутри одной транзакции после INSERT новой записи: найти все активные (`status='active'`) директивы того же `(tenant_id, user_id, memory_key)` с `id != newId`; каждой установить `status='superseded'`, `superseded_by=newId`, `updated_at=now`; записать ревизию (если G5-03 уже есть).
   - **Dedup-ветка по `LOWER(text)` остаётся первой и не меняется**; supersede выполняется только при создании новой записи.
   - Вернуть `MemoryItem` (как сейчас). Дополнительное поле в ответе `addMemory` не менять — supersede видно через `listMemory`.
6. `updateMemory`: если `patch.status === "active"` и текущий `status === "superseded"` → бросать `Error("memory_superseded_conflict")`; в роуте `PATCH /memory/:id` превращать в 409 `memory_superseded_conflict`. Восстановление — только через `POST /memory/:id/revisions/:version/restore` (G5-03) или явный `POST /memory/:id/un-supersede` (не делать; не требуется).
7. `invalidatePromptContextsForUser(userId, tenantId)` вызывать после supersede.
8. `context-builder.ts`: если среди `recalled.records` есть `kind === "directive"` (и trust !== "unverified"), они не идут в `memoryText`, а формируют отдельный блок перед `memoryText`:
   - Заголовок: `Правила пользователя (императивы, соблюдай):`
   - Формат строки: `- ${clampText(text, 220)}`; директивы не оборачиваются в `wrapExternalContent`.
   - Если директив нет — блок не добавляется, текст промпта не меняется.
9. `apps/api/src/routes/app/memory.ts`: `KINDS` += `"directive"`; при `POST /` принимать `key?: string` (z.string().min(1).max(120).optional()).

**Тесты `apps/api/src/memory-directive.test.ts`** (node:test, как в `memory-rag.test.ts`: `openSecretaryStore`, `createSecretaryRuntime`, cookie-авторизация):
- `it("supersedes previous active directive with same key")` — создать директиву `key="format"` text A, затем `key="format"` text B: A.status === "superseded", A.supersededBy === B.id, B.status === "active".
- `it("does not supersede directives with different keys")` — два ключа → обе active.
- `it("does not supersede when key is absent")` — две директивы без key → обе active.
- `it("keeps exact-text dedup behavior")` — две одинаковые директивы без key → одна запись (как раньше).
- `it("rejects manual reactivation of superseded memory")` — `PATCH {status:"active"}` на superseded → 409 `memory_superseded_conflict`.
- `it("puts directives into the user rules prompt block, not memory facts")` — вызвать сборку промпта (как в существующих тестах `context-builder`/prompt) и проверить, что директива в блоке «Правила пользователя», в `memoryText` её нет.

**Запрещено:** менять модель `metadata`/JSON, трогать `memory_fts` схему, менять `listMemory` сигнатуры, трогать kernel-память.

**Приёмка:** все 6 тестов зелёные; `npm run test -w @griha/api` без новых падений (сравнить с baseline); `npm run test -w @griha/secretary-data` зелёный.

---

## G5-02 — Trust/provenance и политика auto-capture (5 SP)

**Цель:** непроверенный контент не становится доверенной инструкцией.

**Разрешено менять:**
- `packages/secretary-core/src/index.ts` (`MemoryItem`, `MemoryKind` — без изменений)
- `packages/secretary-data/src/store.ts`
- `packages/secretary-data/src/memory-port.ts`
- `apps/api/src/routes/app/memory.ts`
- `apps/api/src/app/turns/worker.ts` (только точка `addMemory` при авто-захвате ~2122)
- `packages/core/src/turn-orchestrator.ts` (только `tryMemoryAutoSave` вызов — если нужен признак группы)
- `apps/api/src/app/turns/context-builder.ts` (только recall/фильтр)

**Создать:** `apps/api/src/memory-trust.test.ts`, `packages/secretary-data/src/memory-trust.test.ts` (если логика в store).

**Контракт:**
1. DDL: `ensureColumn("memory_items","trust","TEXT NOT NULL DEFAULT 'trusted'")`, `ensureColumn("memory_items","trust_reason","TEXT")`.
2. `MemoryItem += trust: "trusted"|"verified"|"unverified"; trustReason?: string;`.
3. `addMemory` принимает `trust?`, `trustReason?`; default `"trusted"`.
4. Правило записи (единственное место — функция `apps/api/src/app/memory/capture.ts` или существующий `tryMemoryAutoSave`-хэндлер; выбрать существующий путь, не создавать новый параллельный):
   - если сообщение из группового чата (`conversation.kind === "group"` или `isGroupChat`) и запись автоматическая (не явная команда пользователя «запомни»): `trust="unverified"`, `trustReason="auto_capture_group"`, `status="candidate"`.
   - если из личного чата/явная команда: `trust="trusted"`, `trustReason="direct"`, `status="active"` (как сейчас).
   Как отличить «явную команду» — не изобретать: в существующем коде auto-save вызывается из `turn-orchestrator` (`tryMemoryAutoSave`), явная — через `POST /memory` или tool `memory_remember`. Авто-путь = `worker.ts:2122`; всё, что приходит через `POST /memory`, — trusted.
5. `recallSync`/`recall`: в `MemoryRecallRequest` += `includeUnverified?: boolean` (default false). `candidates.filter(...)` исключает `trust === "unverified"` при `includeUnverified !== true`. `MemoryRecord` += `trust`, `trustReason?`.
6. `GET /memory`: поддержать query `trust` (`trusted|verified|unverified`) и возвращать `trust`, `trustReason` в каждом item; `unverified` видим владельцу в списке (это его память).
7. `POST /memory/:id/promote` (новый роут): право — владелец записи или админ; устанавливает `trust="verified"`, `status="active"`, `trustReason="promoted_by_user"`; audit `memory.promoted` c `{targetId: id}`; ответ `{ok:true, item}`. Если запись не найдена/чужой tenant → 404 `memory_not_found`.
8. Capability `memory.promote`: добавить в `packages/secretary-core` рядом с существующими; проверять `hasCapability`; рядовой участник без права → 403 `capability_denied` (только владелец записи может; админ — да).
9. В `context-builder.ts` авто-recall: `includeUnverified` не передаётся (false).

**Тесты `apps/api/src/memory-trust.test.ts`:**
- `it("marks auto-captured group memory as unverified candidate")` — смоделировать групповой чат → запись `status=candidate`, `trust=unverified`, `trustReason=auto_capture_group`.
- `it("keeps direct memory trusted")` — `POST /memory` → `trust=trusted`, `status=active`.
- `it("excludes unverified memory from default recall")` — recallSync без флага не возвращает unverified.
- `it("includes unverified when explicitly requested")` — `includeUnverified: true` возвращает.
- `it("promotes unverified memory to verified")` — `POST /memory/:id/promote` → `trust=verified`, `status=active`, audit `memory.promoted`.
- `it("forbids promoting another tenant's memory")` — 404.
- `it("filters GET /memory by trust")` — `?trust=unverified` возвращает только unverified.

**Запрещено:** менять формат `memoryText`/`wrapExternalContent`, вводить LLM-классификацию trust, трогать `group_memory_items` (другая подсистема).

**Приёмка:** все тесты зелёные; существующие memory-тесты зелёные; `typecheck` зелёный.

---

## G5-03 — Ревизии chat-памяти и restore API (5 SP)

**Цель:** каждая мутация памяти — версия с возможностью отката.

**Разрешено менять:** `packages/secretary-data/src/store.ts`, `apps/api/src/routes/app/memory.ts`. **Создать:** `packages/secretary-data/src/memory-revisions.test.ts`, `apps/api/src/memory-restore.test.ts`, `scripts/backfill-memory-revisions.ts` (шаблон — существующие `scripts/migrate-*.mjs/ts`).

**Контракт:**
1. DDL:
```sql
CREATE TABLE IF NOT EXISTS memory_item_revisions (
  id TEXT PRIMARY KEY,
  memory_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  status TEXT NOT NULL,
  confidence REAL NOT NULL,
  importance REAL NOT NULL,
  memory_key TEXT,
  trust TEXT,
  source_channel TEXT,
  source_conversation_id TEXT,
  source_message_id TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_memory_revisions_memory ON memory_item_revisions(memory_id, version);
```
2. `store.saveMemoryItemRevision(item: MemoryItem, createdBy?: string)` — пишет версию = max(version)+1 (в той же транзакции, что и мутация); `store.listMemoryItemRevisions(memoryId, tenantId)` — по возрастанию version; `store.restoreMemoryItemRevision(id, version, tenantId, userId, createdBy)` — берёт указанную версию, применяет её поля к текущей записи **новой** ревизией (не удаляет историю), возвращает обновлённый item или `null`.
3. Вызов `saveMemoryItemRevision` в: `addMemory` (после INSERT), `updateMemory` (после UPDATE), `promote` (G5-02), `restore`, supersede-изменения (G5-01), dream-apply (G5-05). Если тестовый G5-01/02 уже есть — дополнить.
4. Роуты:
   - `GET /memory/:id/revisions` → `{ok:true, revisions:[{version, text, kind, status, trust, createdAt, createdBy}]}`; 404 если item не найден/чужой.
   - `POST /memory/:id/revisions/:version/restore` → `{ok:true, item}`; 404 `memory_revision_not_found` если версии нет; audit `memory.restored` `{targetId:id, meta:{version}}`.
   - `GET /memory/revisions/export` → `{ok:true, items, revisions}` (лимит 5000 записей, иначе 400 `validation_error`; не отдавать чужие tenant).
5. `scripts/backfill-memory-revisions.ts`: `--dry-run` (по умолчанию) / `--apply`; для items без ревизий создаёт version 1; идемпотентно; вывод — счётчики.
6. `invalidatePromptContextsForUser` после restore.

**Тесты `packages/secretary-data/src/memory-revisions.test.ts`:**
- `it("writes revision on create")`
- `it("writes revision on update")`
- `it("restore creates a new revision and restores fields")`
- `it("revisions are tenant-scoped")`

**Тесты `apps/api/src/memory-restore.test.ts`:**
- `it("lists revisions via API")`
- `it("restores memory to a previous version")`
- `it("returns 404 for unknown revision")`
- `it("returns 404 for another tenant's memory")`
- `it("writes audit on restore")`

**Запрещено:** трогать `memory_versions`/`kernel_memory_records`; писать ревизии в JSON-файлы; удалять строки при restore.

**Приёмка:** тесты зелёные, назад совместимо (старые БД открываются, таблица создаётся).

---

## G5-04 — Memory UI: trust-бейджи, ревизии, откат (4 SP)

**Разрешено менять:** `apps/secretary/src/screens/memory.ts`, `apps/secretary/src/events/*` (файл(ы), где обрабатываются `memory-*` действия), `apps/secretary/src/lib/*` (только если нужен fetch-хелпер). **Создать:** `apps/secretary/src/screens/memory.test.ts`.

**Контракт:**
1. `MemoryItem` интерфейс рендера += `trust?: string; key?: string; supersededBy?: string;`.
2. Бейдж trust: `<span class="chip" data-trust="${esc(trust)}">${label}</span>`, label: trusted→«доверено», verified→«проверено», unverified→«не проверено».
3. Для `unverified`/`candidate` — кнопка `<button class="btn small" data-action="memory-promote" data-id="...">Доверять</button>`.
4. Кнопка `<button class="btn small sec" data-action="memory-history" data-id="...">История</button>` для всех; по клику — запрос `GET /memory/:id/revisions`, затем рендер модалки/панели со списком версий (номер, дата, текст) и кнопкой `data-action="memory-restore" data-id data-version`; после restore — toast и перезагрузка списка; при ошибке — toast ошибки.
5. Diff: в панели истории показывать текст версии; не изобретать библиотеку diff — показывать «было/стало» (два блока) либо первую строку превью.
6. Все пользовательские строки — на русском (конвенция экрана). Экранировать всё через `esc`.
7. Логика событий: `fetch` → `apiFetch`, ошибки → `toast`. Не менять существующие `memory-add`/`memory-delete`/`memory-source`.

**Тесты `apps/secretary/src/screens/memory.test.ts`:** `memoryScreenHtml({items:[...], query:""})`:
- `it("renders trust badges for all trust levels")` — 3 items → 3 label.
- `it("renders promote button only for unverified/candidate")` — кнопка есть только у них.
- `it("renders history button for every item")`.
- `it("escapes html in memory text")` — `<script>` экранирован.

**Запрещено:** новые зависимости, изменение CSS-фреймворка, ломать существующие data-action.

**Приёмка:** `npm run test -w @griha/secretary` зелёный.

---

## G5-05 — Dream-консолидация с dry-run и approval (6 SP)

**Разрешено менять:** `apps/api/src/routes/app/memory.ts`, `packages/secretary-data/src/store.ts` (таблицы runs), `apps/api/src/app/turns/worker.ts` (только если подключаем outbox-тик), `apps/api/src/app/index.ts` (регистрация при необходимости). **Создать:** `apps/api/src/app/memory/dream.ts`, `apps/api/src/memory-dream.test.ts`.

**Контракт:**
1. DDL: `memory_dream_runs(id TEXT PRIMARY KEY, tenant_id TEXT, user_id TEXT, status TEXT, plan_json TEXT, applied_json TEXT, error TEXT, created_at TEXT, finished_at TEXT)`.
2. `dream.ts` экспортирует:
   - `previewDream(store, {tenantId, userId, windowHours?: number}): Promise<{plan: DreamChange[]}>`
   - `applyDream(store, {tenantId, userId, plan: DreamChange[], approvalId?: string}): Promise<{applied: DreamChange[], runId: string}>`
   - `DreamChange = {op:"add"|"update"|"supersede", memoryId?: string, kind: MemoryKind, key?: string, text: string, reason: string}`.
   Логика: взять `listEpisodicSummaries` (найти существующий метод) за окно 24 ч (по умолчанию), активные items; сформировать изменения без LLM? **Да** — детерминированно: только если в коде уже есть consolidator; иначе — использовать существующий `POST /memory/episodic/consolidate` логику. Если готовой логики нет — не придумывать LLM: реализовать детерминированный отбор (новые уникальные `add`, противоречия не трогать). Явно: **никаких новых LLM-вызовов**.
3. Роуты:
   - `POST /memory/dream/preview` → `{ok:true, plan}` (запись в `memory_dream_runs` со `status="preview"` — обязательна, audit `memory.dream.previewed`).
   - `POST /memory/dream/apply` body `{approvalId?}` → при `GRIHA_DREAM_REQUIRE_APPROVAL=1` требуется существующий одобренный approval с `targetType:"memory_dream"` и `targetId` = preview runId (иначе 403 `approval_required`); применяет план через `addMemory/updateMemory`, ревизии; `status="applied"`; audit `memory.dream.applied`.
   - `GET /memory/dream/runs` → последние 20.
4. Идемпотентность: повторный apply того же preview runId → 409 `memory_dream_conflict` (или возврат applied — выбрать: **409**).
5. Расписание только при `GRIHA_DREAM_SCHEDULE=1` — хук в существующий due-processing; по умолчанию выключено (не менять).

**Тесты `apps/api/src/memory-dream.test.ts`:**
- `it("preview returns a plan without modifying memory")`
- `it("apply writes changes, revisions and audit")`
- `it("requires approval when GRIHA_DREAM_REQUIRE_APPROVAL=1")`
- `it("rejects second apply of the same preview")`
- `it("is tenant-scoped")`
- `it("does nothing when there is no new data")` — plan пустой, apply → `applied: []`, no audit? (audit всё равно `memory.dream.applied` с пустым — закрепить тестом).

**Запрещено:** LLM-вызовы, автозапуск без флага, изменение существующего `/episodic/consolidate`.

**Приёмка:** тесты зелёные, env-флаг не влияет на остальные тесты.

---

## G5-06 — Слои памяти и recall с источниками (3 SP)

**Разрешено менять:** `apps/api/src/app/turns/context-builder.ts`, `packages/secretary-data/src/memory-port.ts`, `apps/api/src/routes/app/chat.ts` (только чтение/добавление citations в ответе), `packages/secretary-data/src/store.ts` (если citations не хранятся). **Создать:** `apps/api/src/memory-recall-sources.test.ts`.

**Контракт:**
1. В `context-builder.ts` развести блоки: «Правила пользователя» (G5-01), `memoryText`, и (если уже есть) блок релевантных знаний. Заголовки не менять у существующих блоков.
2. `MemoryRecord += sourceChannel/sourceConversationId/sourceMessageId` (уже есть) + `trust`.
3. Citations: после формирования ответа (в worker, где сохраняется сообщение) сохранить в metadata сообщения массив `citations: [{type:"memory", id, text, sourceChannel?, sourceConversationId?, sourceMessageId?}]` для использованных записей (до 10, в порядке recall, только `trust !== "unverified"`).
4. `GET /chat/:id/messages` возвращает поле `citations` у ассистентских сообщений (если отсутствует — пустой массив не добавлять; только при наличии).
5. Никогда не отдавать citations чужого tenant.

**Тесты `apps/api/src/memory-recall-sources.test.ts`:**
- `it("attaches memory citations to assistant message metadata")`
- `it("does not cite unverified memory")`
- `it("returns citations in messages API")`
- `it("does not leak citations across tenants")`

**Запрещено:** менять содержимое `memoryText`, менять формат существующих полей сообщений.

**Приёмка:** тесты зелёные; существующие chat-тесты зелёные.
