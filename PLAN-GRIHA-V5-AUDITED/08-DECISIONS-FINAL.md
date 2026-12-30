# 08 — Решения (закрыты, обсуждению не подлежат)

Все решения зафиксированы. Исполнитель не выбирает варианты; при противоречии — `BLOCKED`.

| ID | Решение (FINAL) |
|---|---|
| D1 | Директивы — новый `MemoryKind = "directive"` в `packages/secretary-core/src/index.ts` (добавить в конец union). Существующие `preference` не конвертируются. Zod-`KINDS` в `routes/app/memory.ts` дополняется `"directive"`. |
| D2 | Supersede только по явному `key` (строка, нормализуется: trim → lower → collapse spaces). Если `key` пуст/не передан — директива создаётся без supersede. Семантический матчинг не делается. |
| D3 | `trust` ∈ `"trusted" \| "verified" \| "unverified"`, default `"trusted"`. Auto-запись из группового чата → `trust="unverified"` и `status="candidate"`. `unverified` не попадает в блок инструкций промпта; попадает в recall только если caller передал `includeUnverified: true` (по умолчанию false). `POST /memory/:id/promote` → `trust="verified"`, `status="active"`. |
| D4 | Ревизии chat-памяти — новая таблица `memory_item_revisions`; kernel `memory_versions` не трогать. |
| D5 | Dream: `preview` всегда; `apply` требует approval только при `GRIHA_DREAM_REQUIRE_APPROVAL=1`; иначе применяется сразу с audit. Расписание выключено, пока `GRIHA_DREAM_SCHEDULE=1`. |
| D6 | Delivery-настройки автоматизации хранятся в `recipe_json` под ключом `delivery` (отдельных колонок нет). |
| D7 | Permission mode default = `"ask"` (текущее поведение). |
| D8 | Temporary chat: `ephemeral=1`, `expires_at = now + 24h`; очистка job'ом (soft-delete → затем retention); память/автоматизации/субагенты запрещены. |
| D9 | Bulk delete — soft-delete (`deleted_at`), undo снимает `deleted_at`; физически удаляет только retention. |
| D10 | Queue default = текущий (`normal`); `collect` и `followup` — опции; `collect` дебаунс = 1500 ms (константа в коде). |
| D11 | Pairing: код 6 цифр, TTL 10 минут, одноразовый, хранится как sha256-хэш; approve-окно 45 секунд; rate-limit 5 неудачных попыток / 60 сек на пользователя. |
| D12 | `progress_cards` — на `turn` (несколько строк на turn допустимы, активная = последняя по `updated_at`). |
| D13 | Share snapshot: токен 32 hex (16 random bytes hex), TTL 7 дней, revocable, `noindex`, отдаёт только выбранные сообщения (upto messageId). |
| D14 | Reranker выключен по умолчанию; включается `GRIHA_RERANK_PROVIDER=1`; внешний HTTP endpoint из настроек; при ошибке/таймауте — fallback на текущий порядок. |
| D15 | Синтаксис фильтров парсит сервер: `tag:<v>`, `folder:<v>`, `-source:<v>`, `source:<v>`; неизвестный фильтр → 400 `validation_error`. |
| D16 | Автоматизации: новый default контекста — `isolated` (новый `conversation` на каждый run). Legacy-режим `conversation` включается `recipe.context = "conversation"`. Тест на legacy обязателен. |
| D17 | Все новые поля в API-ответах добавляются, существующие не меняются. Коды ошибок: 400 `validation_error`, 403 `capability_denied`, 404 `*_not_found`, 409 `*_conflict`. |
| D18 | Новые capability: `permission.full`, `approval.resolve.any`, `persona.manage`, `memory.promote`. Добавляются в `packages/secretary-core` (рядом с существующими) и проверяются тестом 403. |
