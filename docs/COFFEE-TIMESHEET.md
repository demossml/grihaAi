# 6.7 Coffee Timesheet Integration

Griha reads the team timesheet through the 6.7 Coffee agent API and can create
change **proposals** (never direct edits). The integration is available in DM
and in active Griha work groups.

## API

 Base URL: `https://app.67coffee.ru/api/agent/v1`  
 Публичный health: `GET https://app.67coffee.ru/health` (не `/api/health`)  
 Auth: `Authorization: Bearer <agent_token>`

The token is created by the owner/manager via admin API with scopes:

- `stores:read`
- `timesheet:read`
- `timesheet:propose`
- `timesheet:proposals:read`

 - Keep the token in server secrets only. Для `http_request` из модели допустим только `secretRef` вида `secret:NAME` (пользователь прислал токен в чат — runtime сохранил его в зашифрованном хранилище). Серверный env (`GRIHA_COFFEE_TOKEN` → `GRIHA_APP_API_TOKEN`) работает, но его читает **серверный** резолвер `resolveCoffeeToken` и передаёт в коннектор как серверный оверрайд (`server:trusted` + `resolvedSecret`); `env:`-`secretRef` из модели запрещён (см. `docs/EXTERNAL-API-SECRETS.md`, W1-01). Не вставляйте токен в текст запроса и не выводите его в ответе.

## Connection options

Option 1 — просто в чате (рекомендуется): отправьте Грише в личку сообщение с токеном и хостом, например `Вот тебе токен для app.67coffee.ru: agt_...`. Runtime сохранит его зашифрованным в `secretary.sqlite` как `secret:API_APP_67COFFEE_RU`; инструменты `coffee_timesheet_*` и `http_request` подхватят его автоматически. Серверный env и перезапуск не нужны.

Option 2 — серверный env (как раньше): задайте `GRIHA_COFFEE_TOKEN` в drop-in для `griha-ai`. Env имеет приоритет над сохранённым секретом.

## Server configuration

Environment variables of the `griha-ai` process:

| Variable | Required | Meaning |
|---|---|---|
| `GRIHA_COFFEE_TOKEN` | optional | `agt_...` agent token; приоритетнее сохранённого секрета (читается серверным резолвером `resolveCoffeeToken`); если env не задан — `secret:NAME` из чата |
| `GRIHA_COFFEE_STORE_UUID` | optional | default store when the token has one store |
| `GRIHA_COFFEE_STORE_UUIDS` | optional | comma-separated default stores |
| `GRIHA_COFFEE_BASE_URL` | optional | override base URL |
| `GRIHA_COFFEE_TIMEOUT_MS` | optional | request timeout, default `20000` |

The token is intentionally never written to `config.json` or the repository. Chat-provided tokens are stored encrypted in `secretary.sqlite` (`app_secrets`), not in logs, memory, or chat history.

Verify after restart:

```bash
curl -s https://app.67coffee.ru/api/agent/v1/me \
  -H "Authorization: Bearer $GRIHA_COFFEE_TOKEN"
curl -s https://app.67coffee.ru/api/agent/v1/stores \
  -H "Authorization: Bearer $GRIHA_COFFEE_TOKEN"
```

## Seller sales rating

`GET /api/agent/v1/sales/sellers?storeUuid=<uuid>&month=YYYY-MM` (scope `sales:read`; `timesheet:read` тоже принимается) возвращает рейтинг продавцов точки за месяц:

- `totalSalesKop` / `totalSalesRub` — общая продажа (net SELL минус PAYBACK);
- `salesCount`, `avgCheckKop` — количество продаж и средний чек;
- `dessertQty`, `dessertSalesKop` — продажа десертов (строки `sales_lines`, категория/товар с признаками десерта/выпечки);
- `cardSalesKop`, `cardSalesCount`, `cardSalesSharePct` — продажа с картой лояльности 6.7 (`sales_receipts.card_id`);
- `bankCardSalesKop`, `cashSalesKop` — оплата банковской картой и наличными (из `cash_operations`);
- `rank`, `sharePct`, `sellerKey`, `sellerName`; `unattributed` — продажи без определённого продавца; `attributionCoveragePct`.

Продавец определяется по `cash_operations.employee_uuid` → `cash_shifts.opened_by_uuid` → `staff_device_link`. Инструмент Гриши: `coffee_sales_sellers` (Telegram и PWA), возвращает JSON как есть — не выдумывай цифры.

## Agent tools

Read-only (в PWA доступны `coffee_timesheet_status`, `coffee_timesheet_get`, `coffee_timesheet_periods`; в Telegram — также остальные инструменты табеля):

- `coffee_timesheet_status` — `/me` (без точки: возвращает статус токена и список точек)
- `coffee_timesheet_get` — `/timesheet` (month/day/staffId)
- `coffee_timesheet_periods` — `/timesheet/periods`
- `coffee_timesheet_rates` — `/timesheet/rates`
- `coffee_timesheet_export` — `/timesheet/export` (json/csv)
- `coffee_timesheet_proposals_list`
- `coffee_timesheet_proposal_get`

Write (proposal only, owner/admin + approval required):

- `coffee_timesheet_propose_change` — `POST /timesheet/proposals`
- `coffee_timesheet_withdraw_proposal` — `POST /timesheet/proposals/:id/withdraw`

A write requires `approval_required` with the matching action and arguments,
then the tool consumes the approval once. The 6.7 Coffee admin approves or
rejects the proposal; Griha cannot mutate the timesheet directly.

## Work groups

The tool is registered in Telegram sub-sessions and therefore available in
groups. A group must be:

1. Discovered by adding the bot (`my_chat_member`).
2. Configured and active (`/groups` in DM or group setup buttons).
3. The sender must pass Griha ACL (`users.json` or `aclMode=open`).

Default presets respond on `@mention` or reply. To answer every message in a
work group, use the `team` / `shop` preset or set `require_mention=false` via
group rules. Proposals additionally require the Telegram sender to be
`owner`/`admin` in Griha ACL.

## Example questions

- «Покажи табель 6.7 Багратиона за декабрь 2026»
- «Сколько часов у Иванова на этой неделе?»
- «Сверь план и факт по точке …»
- «Создай предложение исправить план на 17 декабря» (после approval)

## Одноразовые ключи (2026-12-23)

Если 6.7 Coffee выдаёт ключ, действующий на один запрос, не сохраняйте его как переиспользуемый:
сообщение с пометкой «одноразовый» / «на один запрос» сохраняет секрет с `usageMode=single_use`.
`http_request` и `coffee_*` используют его ровно один раз; повторный вызов возвращает
`secret_single_use_consumed` с просьбой прислать новый токен. Для `coffee_sales_sellers`
и `coffee_timesheet_*` с одноразовым ключом обязательно передавайте `storeUuid`
(или задайте `GRIHA_COFFEE_STORE_UUID`), чтобы не тратить ключ на предварительный `/stores`.
