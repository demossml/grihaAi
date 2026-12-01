# U05 — Cross-chat owner digest

## Цель
Owner-only сводка по workspace: объёмы, расходы, cleaning-вердикты — без ПДн и сырого текста.

## Зависимости
U01, U03

## Зона
- `apps/agent/src/services/workspace/digest.ts` — pure aggregation/format.
- Tool `owner_digest` в `apps/agent/.pi/extensions/workspace/index.ts`.
- Тесты `tests/unit/workspace/digest.test.ts`.

## Сделать
1. Только `canManage` (owner/admin).
2. Группировка по workspace → чаты.
3. Counts: messages, media, expenses (count/sum), cleaning verdicts; без raw_text/имён.
4. `sinceHours` default 24, max 168.
5. Obs `owner.digest.sent` (без содержимого).

## Не делать
- Клиентские ПДн/тексты в ответе.
- Доступ участнику.
- Рассылка в группы (только в ответ владельцу).

## Тесты
Фикстуры: два workspace, разные counts; deny для member; пусто → честные нули.

## Критерий готово
Tool отвечает owner-у; member получает deny; текст без сырых данных.

## Стоп
Нет workspace bindings → использовать `default`.
