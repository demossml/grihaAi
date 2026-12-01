# U10 — Onboarding wizard

## Цель
Добавить фирму/канал без ручного SQL: tools + подсказки.

## Зависимости
U01, U09

## Зона
- Tools `workspace_create`, `workspace_bind_chat`, `workspace_list`, `workspace_show`.
- Owner/admin guard; валидация chat_id.
- Тесты handler/service.

## Сделать
1. `workspace_create(name)` → slug/id.
2. `workspace_bind_chat(chatId, workspaceId, title?)`.
3. `workspace_list` — без секретов.
4. Подсказка: добавить бота в чат → binding.

## Не делать
- Создавать бота/токен.
- Конвертировать группы в forum.
- Писать в чужие чаты.

## Тесты
Service/handler тесты: create/bind/list; deny member; duplicate slug.

## Критерий готово
Владелец может добавить фирму и привязать чат инструментами.

## Стоп
Нужен UI в Telegram → tools достаточно для MVP.
