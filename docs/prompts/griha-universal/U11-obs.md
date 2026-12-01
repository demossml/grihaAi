# U11 — Obs/metrics по workspace

## Цель
События и метрики: workspace volume, mod actions, escalations.

## Зависимости
U01, U05, U06

## Зона
- `@griha/observability` events; `telegram-bot/metrics.ts` при необходимости.
- Тесты event payload (без секретов/текста).

## Сделать
1. `workspace.created/bound/skill.toggled`.
2. `owner.digest.sent` (counts).
3. `moderation.action.queued/approved/rejected`.
4. Никакого raw text/имён.

## Не делать
- Логировать токены/текст/ПДн.

## Тесты
Payload фиксирован; нет запрещённых полей.

## Критерий готово
События пишутся, тесты зелёные.

## Стоп
Нужно менять формат JSONL ломающе → стоп.
