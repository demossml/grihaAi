# F-01. Logout не отзывает серверную сессию; `/auth/sessions` недоступен

**Severity:** High  
**Статус:** open  
**Компоненты:** `apps/api/src/app/auth/routes.ts`, `apps/api/src/app/auth/middleware.ts`, `apps/api/src/app/index.ts`, `apps/secretary/src/app.ts`.

## 1. Проблема
`POST /api/app/auth/logout` очищает только cookie в браузере. Запись сессии в `sessions` остаётся валидной до 30 дней. `GET /api/app/auth/sessions` всегда отвечает `401 app_auth_required`. `POST /api/app/auth/logout` не отзывает серверную сессию.

## 2. Доказательство
- `GET /api/app/auth/logout` пропускается middleware, потому что в `apps/api/src/app/index.ts` skip-условие пропускает все пути, содержащие `/auth/`.
- В `apps/api/src/app/auth/routes.ts` обработчики `/logout` и `/sessions` читают `c.get("appUser")`, но middleware не устанавливает его для `/auth/*`.
- Воспроизведение (2026-12-19): `dev-login` -> `GET /me` 200 -> `POST /auth/logout` 200 -> `GET /me` с той же cookie -> **200**. Cookie продолжает работать.
- Пользовательский эффект: после «Выйти» украденная/сохранённая cookie продолжает давать доступ; список сессий не работает.

## 3. Затронутые файлы
- `apps/api/src/app/auth/routes.ts` - `/sessions`, `/logout`, `/pair/claim`.
- `apps/api/src/app/auth/middleware.ts` - `APP_SESSION_COOKIE`, `requireAppSession`, `getSession`.
- `apps/api/src/app/index.ts` - skip-условие middleware.
- `apps/api/src/app-api.test.ts` / `t3-baseline.test.ts` - регрессионные тесты.
- `docs/SECURITY.md` - описать поведение logout.

## 4. Причина
Смешение двух групп маршрутов:
- публичные `/auth/pair/claim`, `/auth/pair/request`, `/auth/dev-login` - не требуют cookie;
- защищённые `/auth/sessions`, `/auth/logout` - требуют текущую сессию.

Middleware пропускает весь префикс `/auth/`, поэтому защищённые маршруты не получают `appUser`.

## 5. План исправления (по шагам)

### Шаг 1. Явный список публичных auth-маршрутов
В `apps/api/src/app/index.ts` заменить `path.includes("/auth/")` на точный allowlist:
```ts
const PUBLIC_APP_PATHS = new Set([
  "/api/app/meta",
  "/api/app/auth/pair/claim",
  "/api/app/auth/pair/request",
  "/api/app/auth/dev-login",
  "/pult/api/app/meta",
  "/pult/api/app/auth/pair/claim",
  "/pult/api/app/auth/pair/request",
  "/pult/api/app/auth/dev-login",
]);
```
- `isPublicPath(path)` нормализует `/api/app`/`/pult/api/app` (уже есть `normalizeAppPath` в `permissions.ts`).
- Либо проще: монтировать `/auth/sessions` и `/auth/logout` после `sessionMiddleware`, а публичные auth-маршруты оставить отдельным sub-app.

### Шаг 2. Logout отзывает сессии
В `createAuthRoutes`:
- импортировать `getCookie` из `hono/cookie` и `APP_SESSION_COOKIE`.
- В `/logout`:
```ts
const token = getCookie(c, APP_SESSION_COOKIE);
if (token) {
  const found = store.getSession(token);
  if (found) {
    store.revokeAllSessions(found.user.id); // или revokeSession(token) по политике
    store.appendAudit({ tenantId: found.user.tenantId, userId: found.user.id, action: "auth.logout" });
  }
}
clearSessionCookie(c);
return c.json({ ok: true });
```
Решение: отзывать **все** сессии пользователя (как задумано в существующем коде) или только текущую; по умолчанию - все (кнопка «Выйти»). Добавить отдельную `POST /auth/sessions/revoke-all` в будущем.
- `/sessions`: читать token из cookie, `store.getSession(token)`, при отсутствии - 401; возвращать список сессий **без** `token_hash` (он и так не в Session; проверить `listSessions`).

### Шаг 3. Ротация/безопасность
- Не логировать token/cookie.
- Добавить `POST /auth/sessions/:id/revoke` (owner) в улучшении.
- При смене роли/отзыве доступа - `revokeAllSessions`.

### Шаг 4. Обновить PWA
В `apps/secretary/src/app.ts` `case "logout"` уже вызывает `/auth/logout`; после фикса серверная сессия исчезает. Проверить, что UI после logout не показывает старые данные; сбросить `state.me`, `conversations`, `messages`, `providers`, `jobs`, `approvals`.

## 6. Усовершенствование
- Таблица/список сессий в PWA Settings: device/created/expires/last seen; кнопка «Отозвать»; «Выйти везде».
- Слайдинг `last_seen_at` при `getSession` (раз в N минут), отображение активности.
- Ротация session token при логине; TTL короче (7–14 дней) + refresh/повторный pairing.
- Аудит: `auth.logout`, `auth.session.revoked`, `auth.session.revoked_all` без токена.

## 7. Тестирование
- Unit: `revokeSession`/`revokeAllSessions` удаляют запись; `getSession` возвращает null.
- Integration:
  1. dev-login -> me 200 -> logout -> me с той же cookie => **401**;
  2. logout без cookie => 200 идемпотентно;
  3. `/auth/sessions` с cookie => 200 и список; без cookie => 401;
  4. после logout другая сессия того же пользователя тоже отозвана (если revokeAll) или остаётся (если выбран вариант current);
  5. повторный `/auth/pair/claim` с использованным кодом => 400 (регрессия).
- E2E PWA: logout -> экран входа; обновление страницы -> сессия не восстановлена.
- Проверка, что `/api/app/meta`, `/auth/pair/claim` остаются доступны без cookie.

## 8. Совместимость и откат
- API совместим: `/auth/logout` уже есть; меняется только серверная инвалидация.
- Для отката достаточно вернуть прежний skip; но не рекомендуется.
- Миграции БД не требуются.

## 9. Критерии приёмки
- [ ] После logout текущая/все сессии отозваны; `me` с прежней cookie = 401.
- [ ] `/auth/sessions` работает и не раскрывает токены.
- [ ] Есть регрессионные тесты и они зелёные.
- [ ] Публичные auth-маршруты не сломаны.

## 10. Риски / чего не делать
- Не отзывать сессии по `revokeAllSessions` при чужой cookie/IDOR: отзыв только по найденной серверной сессии.
- Не возвращать `token_hash` в API.
- Не логировать cookie целиком.
