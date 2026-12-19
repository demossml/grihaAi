# F-03. Dev-эндпоинты дают owner-сессию без аутентификации при `GRIHA_SECRETARY_DEV=1`

**Severity:** High (условный: при включённом dev-режиме на публичном интерфейсе)  
**Статус:** open  
**Компоненты:** `apps/api/src/app/config.ts`, `apps/api/src/app/auth/routes.ts`, `apps/api/src/app/index.ts`, `deploy/`.

## 1. Проблема
При `GRIHA_SECRETARY_DEV=1`:
- `POST /api/app/auth/dev-login` выдаёт owner-сессию без каких-либо учётных данных;
- `POST /api/app/auth/pair/request` и `/auth/claims` возвращают одноразовый pairing-код владельца без аутентификации.

Если флаг случайно окажется включён на публичном сервере (или за обратным прокси, открытым в интернет), любой сможет получить полный доступ к Грише.

## 2. Доказательство
- `config.devMode = process.env.GRIHA_SECRETARY_DEV === "1"` (`apps/api/src/app/config.ts`).
- В `apps/api/src/app/auth/routes.ts` обработчики проверяют только `config.devMode`, но не источник запроса/секрет.
- `/auth/*` пропускается middleware (см. F-01), поэтому проверки сессии нет.
- В `docs/MINI-APP`/`SECRETARY-PWA` сказано «в production не включать», но код не защищает от ошибки конфигурации.

## 3. Затронутые файлы
- `apps/api/src/app/config.ts` - `devMode`.
- `apps/api/src/app/auth/routes.ts` - `/dev-login`, `/pair/request`, `/claims`.
- `apps/api/src/app/index.ts` - `/meta.devLogin`, `dev/tick`, монтирование.
- `apps/api/src/routes/app-static.ts` / PWA `loginHtml` - показ dev-кнопок.
- `deploy/*.service`/env examples - запрет dev в production.

## 4. Причина
Dev-режим задуман для локальной разработки, но реализован как обычный глобальный флаг без проверки loopback/секрета. Публичные маршруты выдают owner-доступ.

## 5. План исправления

### Шаг 1. Серверная проверка источника
В `apps/api/src/app/auth/routes.ts` ввести `assertDevRequestAllowed(c, config)`:
- если `!config.devMode` -> 404 (как сейчас);
- если `config.devMode`:
  - разрешать только loopback (`127.0.0.1`, `::1`, `localhost`) **или**
  - при наличии `GRIHA_SECRETARY_DEV_TOKEN` требовать заголовок `X-Griha-Dev-Token` (сравнение `timingSafeEqual`);
  - если запрос не loopback и токен не задан/неверен -> 403 `dev_access_denied` + audit.
- Определение IP: `c.req.header("x-forwarded-for")` осторожно (можно подделать за прокси); лучше проверять `c.req.raw` socket/remoteAddress, если доступен, и/или явно требовать токен при наличии `X-Forwarded-For`. Рекомендуемый безопасный вариант: **dev endpoints требуют `GRIHA_SECRETARY_DEV_TOKEN` всегда, кроме прямого localhost-соединения без прокси-заголовков**.

### Шаг 2. Запрет в production
В `resolveSecretaryConfig`:
- если `NODE_ENV === "production"` и `GRIHA_SECRETARY_DEV === "1"`:
  - либо игнорировать devMode и писать warning в лог,
  - либо завершать старт с ошибкой (fail-fast) - предпочтительно для production.
- В `/ready` проверять: `devMode && NODE_ENV === "production"` => `ok:false` (`dev_mode_in_production`).

### Шаг 3. Скрыть dev-кнопки
`/api/app/meta` возвращает `devLogin` только если devMode реально разрешён (с учётом проверки запроса) или вообще не возвращать в production. PWA-кнопки «Войти локально»/«Сгенерировать код» показывать только при `meta.devLogin === true`.

### Шаг 4. `/dev/tick` и `/dev/reminders/dispatch`
- Уже требуют capability `system.dev` (owner `*`), но при `dev-login` любой получает owner.
- После шага 1 доступ к `/dev-login` закрыт; дополнительно ограничить `/dev/*` тем же `isLoopbackOrDevToken`.
- В production `/dev/*` всегда 404.

### Шаг 5. Тесты
- `GRIHA_SECRETARY_DEV` не задан: `/auth/dev-login` -> 404; PWA `meta.devLogin=false`.
- devMode + запрос с `X-Forwarded-For: 203.0.113.1` без dev-token -> 403, сессия не создаётся.
- devMode + loopback -> 200 (локальная разработка).
- devMode + правильный `X-Griha-Dev-Token` с внешнего IP -> 200 (при явной конфигурации).
- `NODE_ENV=production` + devMode=1 -> конфиг/ready возвращает ошибку, `/auth/dev-login` отключён.
- Проверить audit запись `dev.access.denied`.

## 6. Усовершенствование
- Отдельный `GRIHA_ENV=development|production` вместо `NODE_ENV` только.
- Генерация dev-токена на время сессии разработчика, вывод только в локальный терминал.
- Автотест в CI, который проверяет, что `deploy/*production*` не содержит `GRIHA_SECRETARY_DEV=1`.
- Rate limit на dev-маршруты (см. F-06).

## 7. Критерии приёмки
- [ ] На публичном интерфейсе без dev-token невозможен вход по `/dev-login`/`/pair/request`.
- [ ] `NODE_ENV=production` не позволяет devMode незаметно.
- [ ] Локальная разработка не сломана (есть разрешённый localhost/токен).
- [ ] Есть тесты на loopback/non-loopback/токен/prod.
- [ ] `/meta.devLogin` не вводит в заблуждение.

## 8. Риски
- Нельзя доверять `X-Forwarded-For` от клиента; за Caddy нужно настроить trusted proxy / remote IP.
- Не ослаблять проверку до «любой localhost» в multi-tenant/контейнере без понимания network namespace.
- Не логировать `GRIHA_SECRETARY_DEV_TOKEN`.
