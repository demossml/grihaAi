# F-12. Аудит ограничен глобальными 100 строками и фильтруется после выборки

**Severity:** Low  
**Статус:** open  
**Компоненты:** `apps/api/src/app/index.ts` (`GET /audit`), `packages/secretary-data/src/store.ts` (`listAudit`, `audit_events`), PWA settings/audit UI.

## 1. Проблема
`GET /api/app/audit`:
```ts
const entries = store.listAudit(100).filter((e) => !e.tenantId || e.tenantId === user.tenantId);
```
`listAudit(limit)` делает `SELECT * FROM audit_events ORDER BY id DESC LIMIT ?` без фильтра tenant/user. В multi-tenant/нескольких пользователях последние 100 событий могут принадлежать другим tenant, и пользователь получит пустой/неполный список. Также нет пагинации по курсору/смещению и фильтров по action/target.

## 2. Причина
Метод `listAudit` изначально single-tenant; после добавления tenants фильтрация сделана post-query в API.

## 3. План исправления

### Шаг 1. Фильтрованный запрос
В `store.ts`:
```ts
listAudit(filter: { tenantId?: string; userId?: string; action?: string; beforeId?: number; limit?: number } = {}): AuditEvent[]
```
SQL с `WHERE` и индексами:
```sql
CREATE INDEX IF NOT EXISTS idx_audit_tenant_id ON audit_events(tenant_id, id DESC);
```
- `tenantId` фильтрует `tenant_id = ?`, при необходимости `userId = ?` (owner может видеть tenant, member - свои).
- `limit` clamp 1..200.
- Возвращать `nextBeforeId` или `hasMore` для пагинации.

### Шаг 2. API
`GET /api/app/audit?limit=50&before=<id>&action=<...>`:
- capability `audit.read` (owner/admin; member/viewer не видят общий аудит - по политике).
- фильтр tenant/user на сервере; не доверять query для userId (брать из сессии; owner может запросить userId в рамках tenant при необходимости).
- ответ `{ok:true, entries, nextBeforeId, hasMore}`.
- PWA/Пульт: показывать последние N, кнопка «Показать ещё», фильтр по action.

### Шаг 3. Retention/архив
- Не удалять аудит бесконечно: retention policy (например 180 дней) с архивированием/суммаризацией.
- Не писать секреты/PII в meta; проверить существующие вызовы `appendAudit` (meta содержит только tool/mode/ids).
- Для multi-tenant - индексы `(tenant_id, id DESC)`, `(tenant_id, user_id, id DESC)`.

### Шаг 4. Тесты
- Unit: 150 событий tenant A, 100 tenant B -> `listAudit({tenantId:A, limit:50})` возвращает только A, пагинация без дублей/пропусков.
- API: member/viewer `GET /audit` -> 403 `capability_denied`; owner видит только tenant; `before` корректен.
- Проверка, что meta не содержит `apiKey`/cookie/initData (grep/тест).
- Регрессия: существующий audit-экран Пульт/`settings` продолжает работать (у `mini`/settings свой audit-файл, не путать с `audit_events`).

## 4. Усовершенствование
- Экспорт аудита CSV/JSON (owner, фильтры).
- Отдельная таблица/поток security-events с алертами (denied/approval/login).
- Корреляция: `requestId`, `turnId`, `userIdHash`; маскирование PII.
- Read-only роль/аудит-лог для compliance; immutable/append-only (запрет UPDATE/DELETE).
- Time-based partitions в Postgres при SaaS.

## 5. Критерии приёмки
- [ ] Аудит фильтруется в SQL по tenant/user/action.
- [ ] Есть пагинация, нет потери событий при >100.
- [ ] Member/viewer не получают чужой аудит/лишние права.
- [ ] Тесты на изоляцию/пагинацию/секреты зелёные.
