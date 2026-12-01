# U06 — Moderation skill v1 (design-first)

## Цель
Правила модерации: ссылки/флуд/keywords; очередь действий; audit-канал. Без auto-ban.

## Зависимости
U01, U11

## Зона
- `apps/agent/src/services/moderation/*` — rules, actions queue, audit.
- Skill `moderation-v1`.
- Тесты с fake TG API.

## Сделать
1. Rule types: link, flood (N/сек), keyword, mention-spam.
2. `moderation_actions` таблица (status, reason, actor).
3. Audit-канал: событие + кто/что/почему.
4. Default dry-run: только запись в очередь, без delete/restrict.

## Не делать
- Удалять/банить автоматически.
- Трогать чужие чаты без binding.
- Читать личные сообщения.

## Тесты
Правила срабатывают на фикстурах; dry-run не вызывает TG API; audit пишется.

## Критерий готово
Очередь и audit работают; destructive actions = 0.

## Стоп
Нет прав администратора в тестовом чате → только unit/fake.
