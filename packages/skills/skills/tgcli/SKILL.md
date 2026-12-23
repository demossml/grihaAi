---
name: tgcli
description: Telegram CLI (tgcli/GramJS): подключение пользовательского Telegram-аккаунта через диалог и работа с чатами, сообщениями, поиском и отправкой.
tags: [tgcli, telegram-cli, gramjs, telegram, чаты, api_id, api_hash]
commands: [tgcli]
---

# Telegram CLI (tgcli)

Вся настройка идёт **только через диалог с Гришей**. Никогда не проси пользователя открывать терминал, запускать `tg auth` или вводить файлы конфигурации.

## Подключение

1. Если пользователь просит «подключи Telegram CLI», «настрой tgcli» или «подключи мой Telegram» — вызови `tgcli_status`.
2. Если `state=unconfigured`:
   - попроси пользователя один раз создать приложение на `https://my.telegram.org` («API development tools») и прислать в чат `api_id`, `api_hash` и номер телефона в международном формате (`+79991234567`);
   - вызови `tgcli_auth_start({ apiId, apiHash, phoneNumber })`.
   - Если `api_hash` был автоматически сохранён runtime как секрет, пользователь увидит `secret:NAME` — передай его в `apiHash` или `apiHashSecretRef`. Никогда не проси вставить ключ в env-файл.
3. Сервис отправит код в Telegram. Попроси пользователя прислать код в чат и вызови `tgcli_auth_code({ code })`.
4. Если результат `state=password_required` — попроси пароль 2FA и вызови `tgcli_auth_password({ password })`. Пароль не сохраняется.
5. При `state=authorized` пользователь готов. Если снова нужен статус — `tgcli_status`.
6. Для отключения сессии — `tgcli_logout`.

## Работа с аккаунтом

После авторизации доступны:

- `tgcli_chats({ archived?, limit? })` — список диалогов с непрочитанными;
- `tgcli_messages({ chat, limit? })` — последние сообщения чата;
- `tgcli_search({ query, chat?, global?, limit? })` — поиск по чату или глобально;
- `tgcli_send({ chat, message, approvalId? })` — отправка сообщения.

`chat` принимает `@username`, телефон или числовой ID. В PWA `tgcli_send` требует подтверждения; в Telegram сначала вызови `approval_required(action='tgcli.send', arguments={chat,message}, target=chat)` и передай `approvalId`.

## Безопасность и ошибки

- Никогда не выводи `api_hash`, код подтверждения, пароль 2FA или session string в ответе, логах или памяти.
- Telegram CLI работает только в личном диалоге пользователя; в группе верни `tgcli_private_chat_only`.
- Если инструмент вернул `ok:false`, передай `error`/`message` как факт и предложи следующий шаг (`tgcli_status` или повторную авторизацию); не выдумывай успешный результат.
- Если `state=session_invalid` или `tgcli_not_authorized` — попроси повторить подключение через `tgcli_auth_start`.
