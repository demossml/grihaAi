# U12 — Docs + migration + rollback

## Цель
Документировать модель, миграцию и откат; обновить README/ARCHITECTURE.

## Зависимости
U01–U11

## Зона
- `docs/WORKSPACES.md`; README docs table; ARCHITECTURE data paths.
- `IMPLEMENTATION-NOTES-GRIHA-UNIVERSAL.md` финал.

## Сделать
1. Модель данных и precedence.
2. Миграция: default workspace, bind existing chats.
3. Rollback: удалить workspaces.sqlite / отключить tools.
4. Как добавить фирму за 5 шагов.
5. Non-goals/risks.

## Не делать
- Обещать автоматическую миграцию памяти, которой нет.

## Тесты
Ссылки/пути существуют; md-link check.

## Критерий готово
Документ готов; rollback описан.

## Стоп
Docs расходятся с кодом → исправить до коммита.
