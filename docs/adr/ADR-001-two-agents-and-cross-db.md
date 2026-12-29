# ADR-001: «Два агента» (Telegram pi.dev и API/PWA) и чтение чужих SQLite

**Статус:** принято (2026-12-19, R-37; подлежит подтверждению владельцем) · **Контекст:** `AUD-TECH-011`, `docs/ARCHITECTURE-SECRETARY.md`, MASTER-PLAN §4/§9.

## Контекст

На одном хосте работают два процесса:

- `apps/agent` — pi.dev-агент (Telegram-бот), хранит `orchestration.sqlite`, `approvals.sqlite`, `providers.sqlite`, `telegram.sqlite`, `group-memory.sqlite` и пишет в `secretary.sqlite` (Telegram-чаты PWA-секретаря);
- `apps/api` — Hono API + PWA-секретарь + `TurnWorker`, хранит `secretary.sqlite` (`@griha/secretary-data`).

Проблема (AUD-TECH-011): API открывает файлы БД агента напрямую (`control.ts`: `orchestration.sqlite`, `approvals.sqlite`, `providers.sqlite`; `settings.ts`: `telegram.sqlite`, `group-memory.sqlite`) только на чтение — для диагностических панелей владельца и настроек. Формат файлов — внутреннее дело агента, такая связка хрупка.

## Решение

1. **Один источник истины для учёта расхода и лимитов — API-ledger** (`provider_usage` в `secretary.sqlite`). Агент пишет расход через `POST /api/app/usage/record` (bearer `GRIHA_USAGE_INGEST_TOKEN`, R-08), без прямого доступа к SQLite API. Локальный ledger агента (`providers.sqlite`) остаётся кэшем/fallback.
   Помимо токена обязателен `GRIHA_USAGE_INGEST_TENANT_ID`: пока он не задан, `POST /api/app/usage/record` отвечает 404 (ingest выключен, D13(б)).
2. **Память и чаты PWA-секретаря** принадлежат `secretary.sqlite` (API). Агент — адаптер: Telegram-сообщения, адресованные Грише-секретарю, пишутся в `secretary.sqlite` через существующий контракт (как сегодня), но новые интеграции добавляются только через HTTP API, а не через новые SQLite-чтения.
3. **Cross-DB чтения из API разрешены только как read-only диагностика** и перечислены в allowlist `apps/api/src/app/cross-db-policy.ts`:
   - `orchestration.sqlite`, `approvals.sqlite`, `providers.sqlite` — панель владельца (`control.ts`), только чтение;
   - `telegram.sqlite`, `group-memory.sqlite`, `rules.sqlite` — экран настроек (`settings.ts`, чтение) и Mini App «Пульт Гриши» (`mini-app/provider.ts`);
   - **временные исключения read/write** (подлежат устранению в Wave 3, когда агент отдаст HTTP API): `group-memory.sqlite` (approve/reject Mini App), `telegram.sqlite`/`rules.sqlite` (`CREATE TABLE IF NOT EXISTS user_rules`), `approvals.sqlite`/`moderation.sqlite`/`handoffs.sqlite` (решения и очереди Mini App), `traces.sqlite` (API appends PWA turn traces alongside Telegram agent traces; only redacted metadata, no message text). Они явно помечены `mode: "readwrite"` в allowlist; остальное — только `readonly` (`orchestration.sqlite`, `providers.sqlite`).
   Любое новое чтение обязано быть добавлено в allowlist с указанием purpose; тест `cross-db.test.ts` падает, если `new Database(` появляется вне разрешённых модулей.
4. **Целевое состояние (Wave 3+):** панельные данные отдаёт сам агент через локальный HTTP (или общий API-сервис), после чего cross-DB allowlist сжимается до пустого. Полный рефакторинг в этом ADR не выполняется (риск, зависит от решения владельца о продуктах).

## Последствия

- Новые cross-DB чтения запрещены без обновления allowlist и ADR.
- Учёт/лимиты Telegram и PWA сходятся в одном ledger (R-08/R-09); `/usage` бота читает локальный ledger, API — свой.
- Диагностические панели продолжают работать без изменений.
- Проверка: `apps/api/src/cross-db.test.ts` (allowlist + аудит исходников), `usage-ledger.test.ts` (ingest).

## Альтернативы

- Полностью убрать cross-DB сейчас — потребует HTTP-эндпоинтов в агенте и миграции панелей; отложено до Wave 3.
- Объявить два независимых продукта — отклонено: владелец использует оба в одном контуре (Telegram + PWA).
