# U04 — Owner Daily Brief skill

## Цель
Дневной план владельца: диктовка/текст → задачи/напоминания → вечерняя сверка, MSK.

## Зависимости
U01

## Зона
- `packages/skills/skills/owner-daily-brief/SKILL.md`.
- Тест discovery/формата `tests/unit/skills/owner-daily-brief.test.ts`.

## Сделать
1. Skill: утро — собрать план (commitments/reminders/calendar), вечер — сверка.
2. Явно: не выдумывать задачи, не менять чужие commitments, MSK.
3. Использовать существующие tools (`commitment_*`, `group_reminder_*`, `briefing_generate`).
4. Формат: 5–8 строк, пустые секции не печатать.

## Не делать
- Новый агент/фреймворк.
- Автоматические штрафы/оценки сотрудников.

## Тесты
Skill discovered; содержит tools/формат; тест на обязательные секции.

## Критерий готово
Skill в каталоге, тест зелёный.

## Стоп
Нужен новый tool с side-effect → отдельный шаг.
