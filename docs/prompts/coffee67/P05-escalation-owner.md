# P05 — Эскалация владельцу (human-in-the-loop)

## Цель
`bad` и `unknown` (низкая confidence) → ЛС owner фактами; в группе без имён и без морали.

## Решения
- Канал: DM owner
- Confirm-кнопки желательны: `confirm` / `dismiss` под записью проверки
- Не эскалировать стабильный `ok`

## Зона
- `apps/agent/src/services/cleaning/escalation.ts`
- `sendNotify` / resolveOwnerId (существующий путь expense brief — переиспользовать паттерн)
- Callback `cl:<id>:confirm|dismiss` с ACL canManage
- Шаблоны без ФИО
- Тесты escalation

## Сделать
1. Политика `off | dm | confirm` (default `dm` для пилота).
2. Текст DM: chat/thread/zone/verdict/issues + ссылка на сообщение; без «сотрудник виноват».
3. Дедуп повторной эскалации той же check id.
4. Owner должен был написать боту /start (документировать).

## Не делать
- Публичный «плохо» с именем в общем чате.
- Штрафы, списания, интеграции с кассой.

## Критерий готово
Тест: bad → DM; ok → нет DM; callback ACL; нет имён в шаблоне.

## Стоп
Owner не может получить ЛС → инструкция, не ломать группу спамом.
