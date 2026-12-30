# 07 — W5–W6: Retrieval, персоны, верификация

## G5-27 — Cross-encoder reranker (опционально) (5 SP)
**Разрешено менять:** `packages/secretary-data/src/memory-port.ts`, `apps/api/src/app/*search*` (найти), `packages/providers/src/*` (только если нужен HTTP-клиент; иначе `fetch`), `apps/api/src/routes/app/settings.ts` (настройки endpoint/model). **Создать:** `apps/api/src/reranker.test.ts`.
**Контракт (D14):**
1. Интерфейс: `type Reranker = (input: {query: string; docs: Array<{id: string; text: string}>; limit: number}) => Promise<Array<{id: string; score: number}>>` (или синхронный — по месту вызова recallSync; **важно:** `recallSync` синхронный; если reranker асинхронный — включать только в async-пути; в `recallSync` использовать pass-through. Явно: rerank применяется в `recall()` (async), `recallSync` остаётся без rerank).
2. Реализация: если `GRIHA_RERANK_PROVIDER=1` и в настройках задан `rerankEndpoint`/`rerankModel` — `POST endpoint` с `{query, documents, top_n}` (OpenAI-совместимый /rerank формат), таймаут 3000 мс, при любой ошибке/таймауте — вернуть исходный порядок и увеличить метрику/лог `rerank.fallback`.
3. Лимит кандидатов: top 20 на вход, top 5 на выход (или текущий limit).
4. Выключено по умолчанию — поведение не меняется.
**Тесты:** `it("reranks according to provider")`, `it("falls back on timeout/error")`, `it("is disabled by default")`, `it("recallSync ignores reranker")`.
**Запрещено:** новые npm-зависимости, синхронные сетевые вызовы в `recallSync`, кэш-таблицы.

## G5-28 — Каталог персон (4 SP)
**Разрешено менять:** `apps/api/src/routes/app/rooms.ts` (расширить agent-profile), `packages/secretary-data/src/store.ts` (DDL + методы), `apps/secretary/src/screens/rooms.ts`, `apps/secretary/src/events/*`. **Создать:** `apps/api/src/persona-catalog.test.ts`.
**Контракт:**
1. DDL: `ensureColumn("room_agent_profiles","persona_name","TEXT")`, `persona_avatar TEXT`, `persona_color TEXT`, `persona_icon TEXT`, `persona_public INTEGER NOT NULL DEFAULT 0` — **сначала проверить реальное имя таблицы** (`room_agent_profiles`? найти `upsertRoomAgentProfile`); использовать существующую таблицу, не создавать новую.
2. `GET /rooms/:id/agent-profile` возвращает новые поля (аддитивно); `PUT` принимает `personaName` (≤80), `personaAvatar` (https URL ≤500 или эмодзи), `personaColor` (`^#[0-9a-fA-F]{6}$`), `personaIcon` (≤16), `personaPublic` (boolean).
3. Capability `persona.manage` (D18) для изменения публичных персон; в комнате может менять существующая роль manage.
4. `GET /personas` — список персон tenant'а (distinct профили), `POST /personas` (создать профиль-шаблон без комнаты? — **не требуется**; каталог = список профилей существующих комнат + публичные). Не создавать новый роут `POST /personas`. **Уточнение:** задача — только поля и каталог-выдача `GET /personas` (агрегация).
5. UI: в шапке комнаты — аватар/иконка/цвет; в списке комнат — цветная точка; форма редактирования профиля дополняется полями.

**Тесты:** `it("stores persona fields in agent profile")`, `it("validates color and avatar url")`, `it("lists tenant personas only")`, `it("forbids invalid color")`.
**Запрещено:** новая таблица персон, изменение существующих полей профиля.

## G5-29 — Фильтры источников знаний (4 SP)
**Разрешено менять:** `apps/api/src/routes/app/knowledge.ts`, `apps/api/src/routes/app/search.ts`, `packages/secretary-data/src/store.ts` (SQL поиска), `apps/secretary/src/screens/thread.ts`, `apps/secretary/src/events/*`. **Создать:** `apps/api/src/knowledge-filters.test.ts`.
**Контракт (D15):**
1. Парсер `parseFilterQuery(q: string): {text: string; filters: {tags?: string[]; folders?: string[]; source?: string; excludeSource?: string[]}}`: токены `tag:<v>`, `folder:<v>`, `source:<v>`, `-source:<v>` (значение без пробелов; несколько повторов — массив); неизвестный `word:` с двоеточием, где word не из списка и не URL (`http:`/`https:` игнорировать) → 400 `validation_error` (только в `GET /knowledge`/`GET /search` при `strict=1`? — **решение: всегда 400** для неизвестных префиксов, кроме URL).
2. Применить фильтры к выдаче: `tag` — по `tags_json`, `folder` — по полю папки (если есть; иначе по `source`/`name` пути; проверить схему knowledge), `source`/`-source`.
3. `GET /knowledge?q=...` и `GET /search?q=...` принимают `q`; возвращают `{ok:true, items, filters}` (аддитивно).
4. UI: панель «Источники» с чипами; чипы строят q-строку; сброс.

**Тесты:** `it("parses tag and folder filters")`, `it("excludes by -source")`, `it("returns 400 on unknown filter")`, `it("keeps plain query behavior")`.
**Запрещено:** менять FTS-схему, вводить новые таблицы.

## G5-30 — Каталог скиллов (read-only) (2 SP)
**Разрешено менять:** `apps/api/src/routes/app/skills.ts`, `apps/secretary/src/screens/skills.ts`. **Создать:** `apps/api/src/skills-catalog.test.ts`.
**Контракт:** `GET /skills/catalog` → `{ok:true, skills:[{name, version, status, source, description?}]}` — агрегация существующих записей установленных скиллов (найти `listCliSkills`/аналог); внешний индекс **нет**; ничего не устанавливает. UI: вкладка «Каталог» с read-only списком. Тесты: `it("lists installed skills")`, `it("is tenant-scoped")`, `it("never installs anything")` (метод без побочных эффектов — проверить отсутствие изменений в БД).

## G5-31 — E2E + полный прогон + QA-отчёт (4 SP)
**Создать:** Playwright-сценарии в `e2e/` (по существующей конвенции) для: (1) память — директивы/supersede, restore, promote; (2) автоматизация — quiet + deliver_to + deep-link; (3) permission modes; (4) temporary chat + fork; (5) progress card; (6) share snapshot. Прогон: `npm run test`, `npm run typecheck`, `npm run lint`, `npm run test:e2e`. Отчёт `PLAN-GRIHA-V5-AUDITED/QA-REPORT.md` с фактическим выводом (команда → exit code → что покрыто); known issues перечислены.
**Приёмка:** все сценарии зелёные; флаки перечислены с частотой.

## G5-32 — Документация, ADR, реестр (2 SP)
**Разрешено менять/создать:** `docs/COMPETITOR-ADOPTION.md` (статусы `adopted` + ссылки на коммиты для G5-01…G5-30), `docs/IMPLEMENTATION-BACKLOG.md` (строки U-G5-NN), `docs/DECISIONS.md` (ADR D1–D16), `README.md` (раздел-ссылка), `waves/W0..W6-REPORT.md` (если создаются).
**Приёмка:** у каждого G5-ID есть статус и ссылка; `npm run test:scripts` зелёный.
