# U08 — Client intake

## Цель
Просьба клиента → structured ticket → опционально тема форума; эскалация человеку.

## Зависимости
U01, U05

## Зона
- `services/intake/*` — tickets, статусы, SLA.
- Skill `client-intake`.
- Тесты `intake.test.ts`.

## Сделать
1. Парсинг просьбы в ticket (summary, requester, category, urgency).
2. `intake_tickets` таблица; statuses new/in_progress/waiting/closed.
3. Создание темы — только если chat is forum и есть права; иначе reply в текущей.
4. Эскалация человеку, не «вечный автоответчик».

## Не делать
- Автоматически закрывать тикет без ответа.
- Хранить лишние ПДн.
- Создавать темы в чужих чатах.

## Тесты
Фикстуры: создание/переходы; forum/non-forum; deny для member.

## Критерий готово
Ticket создаётся и эскалируется; данные минимизированы.

## Стоп
Нет прав на создание тем → fallback в текущую тему.
