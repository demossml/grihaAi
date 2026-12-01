# U07 — Moderation safety

## Цель
Лимиты, dry-run, human confirm на delete/restrict; защита от ложных банов.

## Зависимости
U06

## Зона
- `moderation/limits.ts`, `moderation/confirm.ts`; callback `mod:<id>:approve|reject`.
- Тесты `moderation-safety.test.ts`.

## Сделать
1. Per-chat лимиты действий/мин; 429 → пауза.
2. Delete/restrict только после approve (owner/admin).
3. Dry-run default; `moderation_mode=live` — явно.
4. Откат/апелляция: audit + статус.

## Не делать
- Массовые удаления.
- Автобан при первом срабатывании.
- Скрывать действия от audit.

## Тесты
Лимит блокирует лишнее; без approve API не вызывается; audit полный.

## Критерий готово
Ни одного destructive action без confirm.

## Стоп
Любая необходимость auto-ban → стоп, только человек.
