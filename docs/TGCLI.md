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

Гриша вызовет `tgcli_status`, затем попросит один раз получить `api_id` и `api_hash` в
[my.telegram.org](https://my.telegram.org) → API development tools и прислать их вместе с
номером телефона в чат. После этого:

1. Гриша вызывает `tgcli_auth_start({ apiId, apiHash, phoneNumber })` и просит код из Telegram.
2. Ты присылаешь код — Гриша вызывает `tgcli_auth_code({ code })`.
3. Если включён 2FA — Гриша попросит пароль и вызовет `tgcli_auth_password({ password })`.
4. После `state=authorized` можно просить:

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
