# Подключение внешних API секретами

Простой сценарий: пользователь присылает токен прямо в чат, runtime сохраняет его
в зашифрованном виде и подставляет агенту только ссылку `secret:NAME`.

## Как пользоваться

В личке с Гришей (Telegram или PWA) напишите, например:

```text
Вот тебе токен для app.67coffee.ru: agt_...
Подключайся и проверь /api/agent/v1/me.
```

Что происходит:

1. Входящее сообщение перехватывается **до** отправки модели.
2. Токен сохраняется AES-256-GCM в таблицу `app_secrets` в `secretary.sqlite`
   (ключ — `GRIHA_MASTER_KEY` или `<GRISH_AI_HOME>/.grish-ai/master.key`).
   В базе нет открытого текста; в историю сообщений, память и промпт провайдера
   попадает только плейсхолдер `[секрет сохранён: secret:NAME]`.
3. Имя секрета выводится из хоста или подписи: например, `app.67coffee.ru` →
   `secret:API_APP_67COFFEE_RU`; если хост не указан — `secret:SECRET_<hash>`.
   Если в сообщении указан хост, секрет привязывается к нему: `http_request` не
   отправит его на другой домен.
4. Если в сообщении есть «одноразовый», «на один запрос», `single-use` или
   `one-time`, секрет сохраняется с `usageMode=single_use`. По умолчанию —
   `reusable`.
5. Агент видит в системном контексте список сохранённых секретов (метаданные,
   без значений) и использует их в `http_request`:

```json
{
  "url": "https://app.67coffee.ru/api/agent/v1/me",
  "method": "GET",
  "auth": { "type": "bearer", "secretRef": "secret:API_APP_67COFFEE_RU" }
}
```

Токен не нужно прописывать в systemd drop-in и перезапускать сервисы.

## Где работает

- PWA (`griha-api`): перехват в `POST /api/app/chat/:id/messages`; хранилище —
  `secretary.sqlite`, общее с Telegram.
- Telegram (`griha-ai`): перехват в extension `app-secrets` на `input`-хуке
  сессии; работает в личке (в группах токены редактируются, но не сохраняются).
- `http_request` умеет `secret:NAME` в обоих каналах; прежние `env:NAME` и
  `file:/absolute/path` продолжают работать.

## Одноразовые ключи

`usageMode` имеет два значения:

- `reusable` — обычный переиспользуемый секрет;
- `single_use` — ключ, действующий на один запрос.

Для `single_use` `AppSecretVault.claimForRequest()` атомарно проставляет
`used_at`; повторный вызов возвращает ошибку `secret_single_use_consumed`.
`resolveRef()` тоже отказывает по уже израсходованному ключу, но не расходует
его сам. `http_request` в PWA и Telegram (через extension `http-client`) использует
`claimForRequest()`; `coffee_sales_sellers`/`coffee_timesheet_*` в PWA — тоже.

Если 6.7 Coffee вернул 401/403 или инструмент вернул `secret_single_use_consumed`,
модель должна сообщить, что одноразовый ключ уже использован, и попросить новый
токен — а не утверждать, что ключ «отозван». Для `coffee_sales_sellers` и
`coffee_timesheet_*` с одноразовым ключом передавайте `storeUuid` (или задайте
`GRIHA_COFFEE_STORE_UUID`), чтобы не тратить ключ на предварительный `/stores`.

## Управление

- PWA API: `GET /api/app/secrets` — список метаданных (имя, host, hint,
  `usageMode`, `usedAt`, `revokedAt`, даты; значения не возвращаются).
- PWA API: `POST /api/app/secrets` — сохранить/обновить секрет:

```json
{
  "name": "API_APP_67COFFEE_RU",
  "value": "agt_...",
  "host": "app.67coffee.ru",
  "hint": "6.7 Coffee agent token",
  "usageMode": "single_use"
}
```

- PWA API: `DELETE /api/app/secrets/:name` — удалить секрет.
- `POST /api/app/secrets` не возвращает значение токена; ответ содержит только
  метаданные. Новое значение для существующего `single_use` секрета сбрасывает
  `used_at`.
- Аудит: события `secret.saved` / `secret.deleted` в `audit_events` (без
  значения токена).

## Ограничения

- Автоперехват срабатывает только в личных диалогах: в общих чатах входящий
  текст не может перезаписать личный секрет.
- Секреты пользователя доступны только его учётной записи (tenant + user).
- `GRIHA_HTTP_ALLOWED_SECRET_REFS` при непустом значении ограничивает и
  `secret:`-ссылки: укажите `secret:NAME` или `secret:*`.
- Ссылки вида `env:NAME` по умолчанию запрещены: их нужно явно перечислить
  в `GRIHA_HTTP_ALLOWED_SECRET_REFS` (точное совпадение строки `env:NAME`).
  Имена `^GRIHA_*`, `*_KEY`, `*_SECRET`, `*_TOKEN`, `*_PASSWORD`, `*MASTER*`
  запрещены всегда, даже если указаны в allowlist. Для серверных токенов
  используйте `file:/run/secrets/...` или `secret:NAME`.
