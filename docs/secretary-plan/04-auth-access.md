# 04. Авторизация PWA, pairing, роли и доступ

## 1. Цель
Безопасный вход в PWA «Гриша-Секретарь» без пароля: одноразовый pairing-код из Telegram-бота. Сохранить существующую owner-only авторизацию Mini App и widget-доступ.

## 2. Текущее состояние
- Telegram Mini App: `apps/api/src/mini-app/auth.ts` — `validateTelegramInitData`, `issueSessionToken` (role owner), `verifySessionToken`, owner allowlist (`ownerUserId`/`GRIHA_MINI_OWNER_IDS`).
- Widget public API: `/api/widgets/auth` — валидный Telegram initData любого пользователя + widget session (`role: widget`) + launch token/членство.
- Telegram бот: owner/ACL в `config.json`, `ChatRegistry`, `rules-auth`.
- PWA отсутствует; cookie-сессий нет.

## 3. Технологии
- `node:crypto`: randomBytes, timingSafeEqual, HMAC-SHA256.
- Хранение: `pwa_pair_codes`, `pwa_sessions` в `secretary.sqlite`; хэши кодов/токенов (SHA-256), не raw.
- Cookie: `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=...`; CSRF: SameSite + проверка `Origin` для mutating-запросов.
- Rate limit: in-memory + таблица (по IP/user/коду), экспоненциальная задержка.
- Pairing link: `https://<host>/app/#/pair?code=<CODE>`; код вводится в PWA (не хранить в логах).

## 4. Потоки

### 4.1. Первый вход в PWA (pairing через Telegram)
```text
1. Пользователь в PWA нажимает «Войти через Telegram».
2. PWA показывает короткий код (или ссылку).
3. В Telegram-боте пользователь отправляет /app (или /app link).
4. Бот проверяет доступ (owner/allowlist), создаёт код:
   code = base32(randomBytes(5)) 8 символов, TTL 5 мин, одноразовый.
   сохраняет sha256(code) в pwa_pair_codes(user_id, expires_at, used_at).
5. Пользователь вводит код в PWA (или открывает ссылку).
6. POST /api/app/auth/pair/claim {code}
   → проверка хэша, TTL, used_at IS NULL
   → помечает used_at, создаёт session:
       token = randomBytes(32).base64url(); в БД sha256(token)
       set-cookie griha_app_session=<token> HttpOnly Secure SameSite=Lax
   → { user, expiresAt }
7. PWA дергает GET /api/app/me.
```
- Альтернативный путь (позже): Telegram Login Widget / OAuth; тот же session.

### 4.2. Последующие запросы
- Middleware `requireAppSession` читает cookie, хэширует, ищет активную сессию, проверяет `expires_at`, tenant/user; кладёт `user` в context.
- Сессия скользящая: TTL 30 дней, обновление при активности (update last_seen_at max раз в минуту).
- Logout: удалить session row + очистить cookie.

### 4.3. Telegram Mini App (без изменений)
- `/api/mini/*`: owner-only, Bearer `owner` session (как сейчас).
- `/api/widgets/auth`: `role=widget` для любого пользователя; `/api/widgets/:id` проверяет launch token/членство/владельца.
- Не смешивать cookie PWA с initData-токенами.

## 5. Роли и capabilities
```ts
type Role = "owner" | "admin" | "member" | "viewer";
const CAPABILITIES: Record<Role, Set<string>> = {
  owner: new Set(["*"]),
  admin: new Set(["chat","tasks","memory","providers.manage","integrations","widgets"]),
  member: new Set(["chat","tasks","memory.read"]),
  viewer: new Set(["chat","memory.read"]),
};
```
- На старте: один tenant `default`, owner = `config.ownerUserId` / `GRIHA_MINI_OWNER_IDS`; при `/app` от не-owner — отказ (как в Мини-апп).
- `requireCapability("providers.manage")` для BYOK, `requireCapability("tasks.write")` и т.д.
- Все запросы к данным фильтруются по `tenant_id`/`user_id`; owner может видеть tenant, member — только своё.

## 6. API
| Метод | Путь | Тело/ответ |
|---|---|---|
| GET | `/api/app/meta` | `{ok, pairingRequired, features}` (без секретов) |
| POST | `/api/app/auth/pair/claim` | `{code}` → `{ok,user,expiresAt}` + Set-Cookie |
| GET | `/api/app/me` | `{ok,user,tenant,capabilities}` |
| POST | `/api/app/auth/logout` | очистка cookie/сессии |
| GET | `/api/app/auth/sessions` | список сессий (owner/admin) |
| DELETE | `/api/app/auth/sessions/:id` | отозвать сессию |

Ошибки: `401 app_auth_required`, `403 app_forbidden`, `400 pairing_invalid`, `410 pairing_expired` (без детализации, существует ли код).

## 7. Где код
```text
packages/secretary-data/src/repos/auth-repo.ts     # pair codes, sessions
packages/secretary-core/src/auth.ts                # типы, capabilities
apps/api/src/app/auth/pairing.ts                   # createPairCode, claimPairCode
apps/api/src/app/auth/middleware.ts                # requireAppSession, requireCapability
apps/api/src/routes/app/auth.ts
apps/agent/.pi/extensions/secretary-app/index.ts   # Telegram команда /app → код/ссылку
```
- В боте `/app` генерирует код через локальный сервис/HTTP internal? В v1 — тот же процесс/БД: `createPairCode()` из shared-репозитория; если бот и API раздельно — оба используют `@griha/secretary-data` и общий `secretary.sqlite`. Команда `/app` доступна только owner/allowlist.

## 8. Telegram-команда `/app`
- В `/app` (личка): создать код, отправить сообщение:
  `Открой PWA: https://<host>/app/ и введи код ABCD-EFGH (действует 5 минут).`
- Privacy: код одноразовый, не логировать; после использования — удалить/пометить.
- Если `GRIHA_SECRETARY_PWA` выключен — `/app` отвечает, что PWA отключён.

## 9. Безопасность
- Rate limit: `/auth/pair/claim` ≤ 5 попыток/мин/IP и ≤ 10/мин на пользователя; блокировка после серии.
- Коды: 8 символов base32 (≥40 бит), TTL 5 мин, одноразовые; хэшировать.
- Cookie: `HttpOnly`, `Secure` (в prod), `SameSite=Lax`; не отдавать в query.
- CSRF: проверять `Origin` на POST/PATCH/DELETE; SameSite=Lax; для критичных действий — повторное подтверждение (approval).
- Сессии: revoke all при смене роли/удалении пользователя; лимит активных сессий.
- Логи: не писать токены/коды; только userId/ip hash/result.
- PWA и Mini App не используют общий Bearer-токен.

## 10. Оптимизация
- Проверка сессии: один индекс по `token_hash`; кэш в памяти (Map с TTL 30 с) для частых запросов, инвалидация при logout/revoke.
- Cookie без JWT: отзыв мгновенный; нет проблемы ротации ключей.
- Pairing-код: только при явном `/app`, не генерировать на каждый рендер.

## 11. Тестирование
- Unit: `pairing.test.ts` — код TTL/one-time/неверный/повторный; hash; capabilities.
- Integration API: `/auth/pair/claim` success → cookie → `/me` 200; без cookie 401; просроченный/использованный код 400/410; revoke session 401; `/app` для не-owner 403.
- Security: rate limit, CSRF Origin mismatch, cookie flags, отсутствие кодов в логах, tenant isolation (member не видит чужой conversation).
- E2E PWA: экран pairing, ввод кода, редирект в чат, logout.

## 12. Критерии приёмки
- [ ] PWA вход возможен по одноразовому коду из Telegram; код живёт ≤5 мин и одноразовый.
- [ ] Cookie HttpOnly/Secure/SameSite; logout/rевоке работает.
- [ ] Owner-only Mini App и widget-авторизация не сломаны.
- [ ] Member не может получить доступ к чужим данным/провайдерам.
- [ ] Все auth-события в audit без секретов.

## 13. Риски/краевые случаи
- Бот и API имеют разные экземпляры БД (разные `/data`) — pairing не сработает: проверять общий volume при старте (health-check).
- Пользователь открыл PWA в обычном браузере на iOS: cookie Secure работает; PWA-установка не обязательна для чата.
- Несколько Telegram-аккаунтов на одного user — identity table; при смене Telegram ID owner обновлять `users.telegram_id` и отзывать старые сессии.
