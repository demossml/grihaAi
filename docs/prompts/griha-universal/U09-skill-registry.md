# U09 — Skill registry per workspace

## Цель
Включать/выключать skills по workspace; default = все (1:1).

## Зависимости
U01

## Зона
- `workspace_skills` (U01) + `src/services/workspace/skills.ts`.
- `core-agent/index.ts` — фильтрация `discoverSkills()`.
- Tools `workspace_skill_enable/disable/list`.
- Тесты filter + wiring.

## Сделать
1. `filterSkillsForWorkspace(skills, enabled)`; `core` всегда включён.
2. Если для workspace ничего не настроено → все (legacy).
3. Session context chatId → workspace → enabled.
4. Только owner/admin меняет.

## Не делать
- Ломать discovery/format.
- Скрывать cleaning skill по умолчанию.
- Глобальные изменения для всех чатов.

## Тесты
Filter: empty=all; enabled list; core always; toggle service.

## Критерий готово
Cleaning доступен по умолчанию; новый workspace может ограничить skills.

## Стоп
Нужно менять формат SKILL.md → стоп.
