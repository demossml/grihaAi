# 17. Multi-tenant, изоляция, лимиты и биллинг

## 1. Цель
Позволить нескольким людям/клиентам пользоваться «Гриша-Секретарь»: у каждого свои данные, провайдерские ключи, лимиты и (опционально) оплата. Сначала self-hosted per-client, затем SaaS.

## 2. Модель tenancy
```ts
export interface Tenant {
  id: string; name?: string; plan: "free"|"pro"|"team"; status: "active"|"suspended";
  createdAt: string; settings?: { timezone?: string; retentionDays?: number };
}
export interface Membership { tenantId: string; userId: string; role: Role; }
```
- В v1: один tenant `default`, owner = `GRIHA_MINI_OWNER_IDS` / `config.ownerUserId`.
- В SaaS: `tenant_id` во всех таблицах и запросах; пользователь может состоять в нескольких tenant (membership).
- Все SQL-запросы репозиториев фильтруют `tenant_id`; тесты IDOR обязательны.

## 3. Варианты изоляции
| Режим | Как | Плюсы | Минусы |
|---|---|---|---|
| Dedicated (self-hosted) | отдельный контейнер + volume/БД на клиента | максимальная изоляция, простая приватность | дороже, ручное обновление |
| Shared worker + Postgres/S3 | tenant_id, RLS/фильтры, per-tenant ключи | дешевле, быстрые обновления | сложнее безопасность/шумный сосед |
| Гибрид | free/pro shared, enterprise dedicated | гибкость | два пути эксплуатации |

Рекомендация: **v1 — Dedicated/один tenant**, модель данных tenant-aware; SaaS — shared с возможностью dedicated для enterprise.

## 4. Хранилище в SaaS
- PostgreSQL: tenants, users, memberships, conversations, messages, turns, turn_events, provider_configs, tasks, reminders, notifications, audit.
- Redis/BullMQ (или Postgres `FOR UPDATE SKIP LOCKED`) — очередь turn; Redis pub/sub/NOTIFY — SSE fan-out.
- S3/MinIO — voice_assets, файлы, экспорты; presigned URL с TTL.
- pgvector — эмбеддинги памяти; полнотекст `tsvector` (русский словарь/простой).
- Per-tenant KMS key / envelope encryption для provider keys; master key в secret manager.
- Row-level isolation: обязательный `tenant_id` в каждом запросе; опционально PostgreSQL RLS как второй слой.

## 5. Лимиты и квоты
```ts
export interface PlanLimits {
  turnsPerDay: number;          // free: 50, pro: 1000
  maxTokensPerTurn: number;     // 8000
  maxAudioSecondsPerDay: number;// 300
  maxStorageBytes: number;
  maxProviderConfigs: number;   // 3
  maxPushSubscriptions: number; // 5
  rateLimitRpm: number;
}
```
- `usage_counters` (tenant/user/day/metric) обновлять при turn/STT/TTS/tool; проверять до выполнения.
- При превышении: `429 quota_exceeded` с понятным сообщением и `resetAt`; soft-limit предупреждение в UI.
- Анти-абьюз: rate limit по IP/user/tenant, max body/audio, запрет параллельных >N turn на tenant.
- Глобальные лимиты оператора (provider keys платформы) + лимиты BYOK (использует ключ пользователя, но токены/стоимость всё равно пишем).

## 6. Биллинг (позже)
- Метрики: tokens in/out, audio seconds STT/TTS, tool calls, storage; писать `usage_events` (tenant, user, metric, qty, cost, ts).
- Планы: Free/Pro/Team; подписка через Stripe/ЮKassa (выбор по региону); webhook → `tenant.plan`.
- Инвойсы/чеки; лимиты по плану; даунгрейд — read-only/limited.
- BYOK: пользователь платит провайдеру сам; платформа берёт fee за сервис (или бесплатный self-hosted).
- Прозрачность: показывать usage и estimated cost в настройках PWA.

## 7. API (admin/owner)
| Метод | Путь | Описание |
|---|---|---|
| GET | `/api/app/tenant` | текущий tenant, участники, план |
| PATCH | `/api/app/tenant` | настройки (name, timezone, retention) |
| GET/POST | `/api/app/tenant/members` | приглашение/список (owner/admin) |
| PATCH/DELETE | `/api/app/tenant/members/:id` | роль/удаление |
| GET | `/api/app/usage` | usage/counters за период |
| GET | `/api/app/billing` (v2) | подписка/инвойсы/портал |

## 8. Где код
```text
packages/secretary-core/src/tenant.ts        # Tenant, Role, PlanLimits
packages/secretary-data/src/repos/{tenant,membership,usage}-repo.ts
packages/secretary-data/src/postgres/*       # v2
apps/api/src/app/tenant/service.ts
apps/api/src/app/usage/limits.ts             # middleware/проверка квот
apps/api/src/routes/app/tenant.ts
apps/api/src/routes/app/usage.ts
apps/api/src/app/billing/*                   # v2 (Stripe/ЮKassa webhook)
```

## 9. Оптимизация
- Индексы с `tenant_id` первым: `(tenant_id, user_id, updated_at)`, `(tenant_id, status, next_run_at)`.
- Кэш tenant/plan в памяти на 30–60 с; инвалидация при изменении.
- Очередь: fair scheduling (не дать одному tenant занять все воркеры); лимит concurrency per tenant.
- Usage counters: инкремент в Redis/атомарно, периодический flush в БД; не блокировать каждый запрос тяжёлой транзакцией.
- S3 presigned URLs — не проксировать большие файлы через API.

## 10. Тестирование
- Isolation: member tenant A не читает/не меняет данные tenant B (conversations, turns, providers, tasks, widgets, memory) → 404; owner A не видит B.
- Tenant switch: переключение активного tenant в PWA, cookie/session привязана к user+tenant; проверить.
- Quota: превышение turns/day → 429; сброс по времени; soft-limit.
- Rate limit: 429 при флуде; изоляция счётчиков по tenant.
- Billing (v2): webhook идемпотентен, подписка меняет план; даунгрейд применяет лимиты.
- Load: 10 tenant × 10 пользователей на shared Postgres — проверить fair scheduling/нет утечек.

## 11. Критерии приёмки
- [ ] Tenant-aware схема/репозитории; изоляция подтверждена тестами.
- [ ] Dedicated self-hosted режим работает без изменений в коде (один tenant).
- [ ] Квоты/лимиты проверяются до тяжёлых операций; usage есть в API/UI.
- [ ] Есть план миграции SQLite → Postgres (репозитории не протекают).
- [ ] Биллинг (если включён) идемпотентен и не влияет на доступ при сбоях.

## 12. Риски
- Утечка между tenant — критична; RLS/фильтры + тесты IDOR на каждый repo/route.
- Шумный сосед — fair queue + per-tenant concurrency.
- Миграция SQLite→Postgres — двойной период/экспорт-импорт; не делать без бэкапа/тестов на копии.
- Юридические требования (152-ФЗ/GDPR) — регион хранения, DPA, удаление данных.
