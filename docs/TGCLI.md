# Telegram CLI (tgcli)

Интеграция пользовательского Telegram-аккаунта через **GramJS** (`telegram`), основанная на
[zeroexcore/tgcli](https://github.com/zeroexcore/tgcli). Всё подключение и управление идёт
**только через диалог с Гришей** — терминал, ручное редактирование файлов и `tg auth` не нужны.

## Возможности

- подключение аккаунта по `api_id`, `api_hash`, номеру телефона, коду из Telegram и паролю 2FA;
- список диалогов (`tgcli_chats`);
- чтение сообщений (`tgcli_messages`);
- поиск по чату и глобальный поиск (`tgcli_search`);
- отправка сообщения от имени пользователя (`tgcli_send`) с подтверждением;
- статус подключения (`tgcli_status`) и отключение сессии (`tgcli_logout`).

## Как подключить через диалог

Напиши Грише:

```text
Подключи Telegram CLI
```

Гриша вызовет `tgcli_status` и выдаст пошаговую инструкцию. Единственный шаг вне чата —
получить `api_id` и `api_hash` в браузере:

1. Открой `https://my.telegram.org` (терминал, конфиги и `tg auth` не нужны).
2. Войди по номеру телефона и коду из Telegram.
3. Открой «API development tools».
4. Если приложения ещё нет — создай его: название и short name любые (например `griha`), Platform можно оставить Desktop, URL можно не заполнять.
5. Скопируй `api_id` и `api_hash`.
6. Пришли в этот чат одним сообщением: `api_id: ...`, `api_hash: ...`, `телефон: +79991234567`. `api_hash` сохранится зашифрованно.
7. Гриша вызовет `tgcli_auth_start({ apiId, apiHash, phoneNumber })`, Telegram отправит код — пришли код в чат.
8. Если включён 2FA — пришли пароль 2FA в чат; он не сохраняется.
9. После `state=authorized` можно просить:

```text
Покажи мои чаты в Telegram
Прочитай последние 20 сообщений из @username
Найди в Telegram сообщения про договор
Отправь в @username: привет
Отключи Telegram CLI
```

## Хранение

Всё хранится per-user в зашифрованном `app_secrets` (`secretary.sqlite`):

| Secret | Назначение |
|---|---|
| `TGCLI_API_ID` | `api_id` (внутренний) |
| `TGCLI_API_HASH` | `api_hash` (внутренний) |
| `TGCLI_SESSION` | StringSession GramJS после успешного входа (внутренний) |
| `TGCLI_AUTH_STATE` | временное состояние авторизации (код/2FA), TTL 10 минут |

Пароль 2FA не сохраняется. Если `api_hash` был сохранён runtime как пользовательский секрет
(например, `secret:SECRET_...`), его ссылку можно передать в `tgcli_auth_start` через `apiHash`
или `apiHashSecretRef`.

## Каналы и права

- Доступно в личном диалоге PWA и Telegram.
- В групповых чатах `tgcli_*` возвращает `tgcli_private_chat_only`.
- `tgcli_send` в PWA требует approval (риск high); в Telegram-расширении требует
  `approval_required(action='tgcli.send', arguments={chat,message}, target=chat)` и `approvalId`.
- Код подтверждения, `api_hash`, пароль 2FA и session string никогда не попадают в ответы и логи.

## Пакет и тесты

- `packages/tgcli` (`@griha/tgcli`) — обёртка над GramJS, `createTgCliService` и адаптер
  `AppSecretVault → TgCliSecretStore`.
- `packages/tgcli/src/service.test.ts` — тесты сценария авторизации с 2FA, чтения и отправки
  на fake-клиенте.
- Telegram-расширение: `apps/agent/.pi/extensions/tgcli/index.ts`.
- PWA worker: ветка `tgcli_*` в `apps/api/src/app/turns/worker.ts`.
