---
name: coffee-external-api
description: Работа с внешним API 6.7 Coffee (app.67coffee.ru/api/external/v1): продажи, каталог, заказы, лояльность, сотрудники, аналитика и рейтинг продавцов. Use when the user asks about 6.7 Coffee, внешний API кофейни, продажи/каталог/заказы/лояльность кофейни, рейтинг продавцов, or the coffee external API.
tags: [coffee, external-api, sales, catalog, loyalty, orders]
---

# 6.7 Coffee External API

Внешний API кофейни живёт на базе:

`https://app.67coffee.ru/api/external/v1`

Авторизация — ключ `scx_...` в заголовке `X-API-Key` или `Authorization: Bearer`.
Ключ НИКОГДА не выводится в текст ответа, не записывается в память, не попадает в логи и не передаётся в URL query.

## 1. Как брать ключ

1. Посмотри в системный контекст: там перечислены сохранённые секреты (`secret:NAME`, метаданные без значения).
2. Для этого API используй отдельный `secret:NAME` с ключом `scx_...`, привязанный к `app.67coffee.ru`.
   ВАЖНО: `secret:API_APP_67COFFEE_RU` занят токеном `agt_...` для agent API (`/api/agent/v1`, инструмент `coffee_sales_sellers`). Не перезаписывай его и не передавай в этот секрет `scx_...` — иначе сломается рейтинг продавцов и табель. Для внешнего ключа должно быть отдельное имя (например `secret:API_EXTERNAL_APP_67COFFEE_RU`; если автосохранение создало `secret:SECRET_...`, используй это имя после проверки метаданных). В `http_request`:

```json
{
  "url": "https://app.67coffee.ru/api/external/v1/me",
  "method": "GET",
  "auth": { "type": "header", "header": "X-API-Key", "secretRef": "secret:NAME" }
}
```

Допустим и `auth: { "type": "bearer", "secretRef": "secret:NAME" }` — gateway принимает оба варианта.
3. Если сохранённого секрета нет — скажи пользователю, что нужен ключ 6.7 Coffee, и попроси прислать его в личном чате (runtime сам сохранит его как `secret:NAME`). Не проси класть ключ в env-файл или переписывать конфиг.
4. Если пользователь говорит, что ключ одноразовый («на один запрос», `single_use`), он сохраняется с `usage_mode=single_use` и расходуется одним запросом. Не делай с ним preflight `/me`, `/meta/version` или повторные вызовы; при `secret_single_use_consumed` сообщи, что одноразовый ключ уже использован, и попроси новый. Для `coffee_sales_sellers`/`coffee_timesheet_*` с одноразовым ключом передавай `storeUuid`.
5. Никогда не печатай значение ключа и не маскируй его «своими» символами. Если нужно сослаться на ключ — используй `id`, `name` из `/me` или имя `secret:NAME`.

## 2. Self-discovery (делай сам, без угадывания)

Перед работой с незнакомым разделом проверь:

1. `GET /me` — что за ключ, его `scopes`, разрешённые `storeUuids`, `rateLimitRpm`.
2. `GET /meta/version` — версия сервиса/схемы.
3. `GET /meta/openapi.json` — это не стандартный OpenAPI с `paths`, а декларативный список групп (`system`, `catalog`, `orders`, `customers`, `loyalty`, `timesheet`, `stock`, `analytics`, `admin`). Считай его подсказкой, а не гарантией: часть заявленных путей внутри шлюза не смапплена и отвечает 404.
4. Для конкретного объекта сначала читай его read-only запросом. Не угадывай путь и метод мутации: если 404 — сообщи, что роут не найден, и не подбирай обходные внутренние пути.

### Проверенные read-only маршруты (декабрь 2026)

- system: `/me`, `/health`, `/meta/version`, `/meta/openapi.json`, `/audit/events?limit=5`
- catalog: `/catalog/products`, `/catalog/categories`, `/catalog/product-groups`, `/catalog/combos` (`/catalog/stop-list` пока 403 `feature disabled`)
- orders: `/orders`
- customers: `/customers`
- loyalty: `/loyalty/settings`
- stock: `/stock/items`, `/stock/balances`
- stores: `/stores`
- analytics: `/analytics/summary`, `/analytics/margin`, `/analytics/products`, `/analytics/peaks`, `/analytics/stock/summary`
- timesheet: `/timesheet?storeUuid=<uuid>&month=YYYY-MM`, `/timesheet/periods?storeUuid=<uuid>` (без `storeUuid` будет 400)

Не работают/не замаплены во внешнем API: `/loyalty/levels`, `/loyalty/offers`, `/payroll/rates`, `/timesheet/rates`, `/stock/summary`; голые `/analytics`, `/reports`, `/margin` — 404. Рейтинг продавцов — НЕ во внешнем API: он доступен через agent API `/api/agent/v1/sales/sellers?storeUuid=<uuid>&month=YYYY-MM` и инструмент `coffee_sales_sellers`, а не через `scx_`-ключ.

Используй `GET /api/external/v1/...` с `secret:NAME` и, если ключ привязан к точке, передавай `X-Store-UUID` (или `storeUuid`) из `storeUuids` в `/me`.

## 3. Что можно делать самому, а что только с подтверждением

### Можно самому (READ_ONLY)

- `GET /me`, `GET /health`, `GET /meta/version`, `GET /meta/openapi.json`.
- Любые `GET`/`HEAD`, которые разрешены scopes ключа: каталог, аналитика, табель/график, заказы, клиенты, лояльность, точки, остатки, отчёты.
- `GET /audit/events` — если позволяет scope (не раскрывай ключи и персональные данные без необходимости).
- Чтение делать минимальными порциями: фильтры по точке/периоду, без выгрузки всей базы.

### Только после карточки и `ПОДТВЕРЖДАЮ`

Любая мутация и всё, что меняет состояние кофейни:

- `POST`, `PUT`, `PATCH`, `DELETE` (заказы, статусы, оплаты, клиенты, карты, лояльность, ваучеры, офферы, табель, ставки, стоки, закупки, каталог, цены, стоп-лист, сотрудники, настройки).
- Массовые операции, удаления, финансовые/бонусные начисления, отправка сообщений/уведомлений, публикации.
- Любое действие с необратимым или финансовым последствием.

Перед мутацией покажи пользователю карточку подтверждения:

```text
Карточка подтверждения:
Действие: POST /api/external/v1/... (что именно изменится)
Точка: <название и storeUuid>
Ключ: id=<id>, name=<name> (без значения ключа)
Параметры: <метод, query, JSON-тело без секретов>
Ожидаемый результат: <что вернёт API и что изменится>
Риск: <низкий/средний/высокий; что можно откатить>
Для выполнения напиши: ПОДТВЕРЖДАЮ
```

Жди именно явного `ПОДТВЕРЖДАЮ` от этого пользователя в этом диалоге. Одно подтверждение действует только на одну конкретную операцию с указанными параметрами; для другой операции или других параметров запроси подтверждение заново. Не считай «ок», «давай», «сделай» подтверждением, если пользователь не увидел карточку.

## 4. Запреты

- НИКОГДА не используй `ADMIN_TOKEN`, `X-Admin-Token`, внутренние `/api/admin/*` и не проси их у пользователя. Внешний ключ `scx_...` не даёт доступа к админке.
- Не обходи scopes и `storeUuids`: если API вернул `scope_denied` или `store_forbidden`, не ищи обходной роут и не подменяй точку.
- Не повторяй мутацию вслепую: при таймауте/сетевой ошибке сначала проверь состояние read-only запросом, затем сообщи результат и запроси решение.
- Не управляй ключами через `/api/admin/external/keys` и не создавай/не отзывай ключи самостоятельно.
- Не выводи ключ, не сохраняй его в памяти/документах и не вставляй в текст ответа.

## 5. Ошибки

| Ответ | Что делать |
|---|---|
| `401 unauthorized` / `key_expired` | Ключ не найден, отозван, истёк или одноразовый ключ уже израсходован. Проверь, что используется правильный `secret:NAME`; если это `single_use` — не повторяй запрос, попроси новый токен. |
| `secret_single_use_consumed` | Одноразовый ключ уже использован. Не повторяй запрос; сообщи пользователю и попроси новый токен. |
| `403 scope_denied` | Нужен scope `<domain>:read` или `<domain>:write` (или `*`). Назови пользователю необходимый scope и операцию; не обходи. |
| `403 store_forbidden` | Ключ ограничен списком `storeUuids` из `/me`. Используй разрешённую точку; чужую не подставляй. |
| `404 not_found` | Роут/метод не найден (в ответе могут быть `candidates`). Сверь `/meta/openapi.json`, не выдумывай мутацию, доложи. |
| `409` / конфликт состояния | Покажи текущее состояние (read-only) и причину конфликта; не повторяй мутацию без нового подтверждения. |
| `429 rate_limited` | Учти `rateLimitRpm` из `/me`; выдержи паузу/бэкофф, не долби API. |
| `503 gateway_not_ready` | Внутренний шлюз временно недоступен. Сообщи пользователю, не подменяй API другим источником. |

## 6. Рабочий цикл

1. Определи задачу и точку; проверь наличие `secret:NAME` для `app.67coffee.ru`.
2. Вызови `GET /me` → зафиксируй scopes, storeUuids, rateLimitRpm.
3. Найди нужный read-only роут через `/meta/openapi.json` и прочитай объект.
4. Если нужна мутация — собери карточку и дождись `ПОДТВЕРЖДАЮ`.
5. Выполни операцию ОДИН раз с точными параметрами.
6. Проверь результат read-only запросом (объект/список/`/me`; `/audit/events` — если доступен scope).
7. Отчитайся фактами: что запрошено, что вернулось, что изменено, что не удалось проверить. Ничего не выдумывай.

## 7. Примеры

Проверка ключа:

```json
{
  "url": "https://app.67coffee.ru/api/external/v1/me",
  "method": "GET",
  "auth": { "type": "header", "header": "X-API-Key", "secretRef": "secret:<имя scx-секрета>" }
}
```

Каталог по точке:

```json
{
  "url": "https://app.67coffee.ru/api/external/v1/catalog/products",
  "method": "GET",
  "headers": { "X-Store-UUID": "<storeUuid из /me>" },
  "auth": { "type": "header", "header": "X-API-Key", "secretRef": "secret:<имя scx-секрета>" }
}
```

Аналитика:

```json
{
  "url": "https://app.67coffee.ru/api/external/v1/analytics/summary?from=2026-12-01&to=2026-12-31",
  "method": "GET",
  "auth": { "type": "header", "header": "X-API-Key", "secretRef": "secret:<имя scx-секрета>" }
}
```

Контракт роутов — живой `/meta/openapi.json` плюс проверенные маршруты выше. Файла `docs/SPEC-EXTERNAL-API-2026-12-19.md` в репозитории нет.
