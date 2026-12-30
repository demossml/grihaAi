# 10 — Трассировка: 20 идей → задачи (всё покрыто)

| # | Идея из `GRIGA-IDEI-IZ-3-PROEKTOV.md` | Задачи |
|---|---|---|
| 1 | Память-директивы + supersede | G5-01 |
| 2 | Trust/provenance | G5-02 |
| 3 | Event-intents («когда X — напомни Y») | **G5-33** (добавлена: W4, см. ниже) |
| 4 | Permission modes | G5-13 |
| 5 | Quiet-автоматизации + изолированный контекст | G5-07, G5-08 |
| 6 | Очередь steer/followup/collect + Send now | G5-21 |
| 7 | Topics: fork, temporary, bulk, undo | G5-19, G5-20 |
| 8 | Shareable chat snapshot | G5-25 |
| 9 | Automation deep-links | G5-09 |
| 10 | progress_card | G5-22 |
| 11 | Парный доступ / pairing | G5-16 |
| 12 | Sandbox vs tool policy vs elevated + explain | G5-15 (explain), G5-17 (док) |
| 13 | Standing orders (программы) | G5-34 (добавлена: W5, см. ниже) |
| 14 | RAG reranker | G5-27 |
| 15 | Контекстные режимы + фильтры источников | G5-23, G5-29 |
| 16 | Показ источников | G5-06, G5-24 |
| 17 | Каталог персон | G5-28 |
| 18 | Dream + ревизии | G5-03, G5-05 |
| 19 | Usage/file graph | G5-26 |
| 20 | doctor + threat model | G5-17, G5-18 |
| 21 | Skills marketplace | G5-30 |
| 22 | Локальные триггеры | G5-10 |
| 23 | Управление автоматизациями из чата | G5-11 |
| 24 | Takeover | G5-12 |
| 25 | Слои памяти | G5-06 |
| 26 | @-упоминания | G5-23 |
| 27 | Approval authority / агент не апрувит сам | G5-14 |
| 28 | doctor | G5-18 |

## G5-33 — Event-intents (5 SP, W4, P1) — ДОБАВЛЕНО при аудите (идея #3 не была покрыта)

**Разрешено менять:** `packages/secretary-data/src/store.ts` (DDL + методы), `apps/api/src/routes/app/chat.ts` (CRUD), `apps/api/src/app/turns/context-builder.ts` (проверка перед ответом), `apps/api/src/app/turns/worker.ts` (проверка/срабатывание), `apps/secretary/src/screens/thread.ts`, `apps/secretary/src/events/*`. **Создать:** `apps/api/src/event-intents.test.ts`.

**Контракт:**
1. DDL: `event_intents(id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, conversation_id TEXT, trigger_keyword TEXT NOT NULL, action_text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', ttl_hours INTEGER, expires_at TEXT, fired_at TEXT, created_at TEXT NOT NULL)` + индекс `(tenant_id, user_id, status)`.
2. Семантика (OpenClaw): перед формированием ответа в `context-builder.ts` проверить активные intents пользователя: если входящее сообщение содержит `trigger_keyword` (регистронезависимо, как подстрока; нормализовать ё→е) — в промпт добавляется строка `Событие: пользователь упомянул «<keyword>». Напоминание: <action_text>`; `fired_at=now`, `status='fired'` (одноразово) — отметить в БД после использования (не до). TTL: `expires_at = now + ttl_hours` (default 168 ч), истёкшие не срабатывают.
3. API: `POST /chat/:id/intents` body `{triggerKeyword: string (1..200), actionText: string (1..2000), ttlHours?: number (1..720)}` → `{ok:true, intent}`; `GET /chat/:id/intents` → список; `DELETE /chat/:id/intents/:intentId` → cancel (status cancelled). Права — владелец чата/участник; audit `intent.created/cancelled/fired`.
4. UI: в меню чата «Напоминание по событию» → форма (2 поля), список активных, отмена.
5. Инструмент агенту не добавлять; создание — только явным API/UI.

**Тесты `apps/api/src/event-intents.test.ts`:**
- `it("fires an intent when keyword appears in a message")` — prompt содержит действие; status fired; fired_at установлен.
- `it("does not fire twice")`
- `it("does not fire expired intents")`
- `it("is case- and ё-insensitive")`
- `it("is tenant-scoped and cancellable")`

## G5-34 — Standing orders / «программы» (4 SP, W5, P2) — ДОБАВЛЕНО при аудите (идея #13 не была покрыта)

**Разрешено менять:** `packages/secretary-data/src/store.ts` (DDL), `apps/api/src/routes/app/goals.ts` (или где living цели), `apps/api/src/app/turns/context-builder.ts` (инъекция в промпт), `apps/secretary/src/screens/tasks.ts`/`goals`-экран (найти), `apps/secretary/src/events/*`. **Создать:** `apps/api/src/standing-orders.test.ts`.

**Контракт:**
1. DDL: `standing_orders(id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, name TEXT NOT NULL, scope TEXT NOT NULL, triggers_json TEXT NOT NULL DEFAULT '[]', approval_gates_json TEXT NOT NULL DEFAULT '[]', escalation_rules TEXT, enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`.
2. Семантика: активные standing orders пользователя инъецируются в системный промпт блоком «Постоянные полномочия (программы):» с полями scope/triggers/approval gates/escalation; **не выполняются автоматически** — это контекст для агента. Лимит: ≤5 программ, ≤8000 символов суммарно (иначе 400).
3. API: CRUD `GET/POST/PATCH/DELETE /standing-orders` (capability `automation.manage`), audit `standing_order.created/updated/deleted`.
4. UI: раздел «Программы» (список + форма), пометка «агент действует в рамках правил; изменения требуют подтверждения по approval gates».

**Тесты `apps/api/src/standing-orders.test.ts`:**
- `it("injects enabled standing orders into the prompt")`
- `it("does not inject disabled orders")`
- `it("enforces the 5-order limit")`
- `it("is tenant-scoped")`

**Примечание:** мат.ёмкость: 34 задачи (вместо 32), +9 SP → итого 34 задачи, ~134 SP. Обновить `02-MATRIX.tsv`: G5-33 (W4, 5 SP), G5-34 (W5, 4 SP) — добавить строки при раздаче (или считать приложением ниже).
