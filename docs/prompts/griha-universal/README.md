# Серия промптов: Griha → универсальный multi-workspace секретарь

Исследование: [`../../RESEARCH-GRIHA-UNIVERSAL-SECRETARY.md`](../../RESEARCH-GRIHA-UNIVERSAL-SECRETARY.md)
Правила: `RULES-FOR-CODER-AGENT.md`
Отчёт: `../../IMPLEMENTATION-NOTES-GRIHA-UNIVERSAL.md` (секция Uxx)

## Порядок

Один промпт = один коммит/один результат. Красные тесты → стоп.
U00 → U01 → U02 → U03 → U04 → U05 → U09 → U10 → U11 → U12.
U06–U08 (модерация/intake) — после пилота workspace, только dry-run.

| ID | Файл | Суть |
|----|------|------|
| U00 | `U00-inventory.md` | Инвентаризация multi-chat capacity |
| U01 | `U01-workspace-model.md` | Workspace/ChatBinding + миграция |
| U02 | `U02-topic-policy.md` | Policy per chat + per topic |
| U03 | `U03-memory-isolation.md` | Scope guard, запрет утечки |
| U04 | `U04-owner-daily-brief.md` | Дневной план владельца |
| U05 | `U05-owner-digest.md` | Cross-chat digest (owner-only) |
| U06 | `U06-moderation-v1.md` | Модерация: правила, queue, audit |
| U07 | `U07-moderation-safety.md` | Dry-run, лимиты, human confirm |
| U08 | `U08-client-intake.md` | Просьба → ticket → тема |
| U09 | `U09-skill-registry.md` | Skills per workspace |
| U10 | `U10-onboarding.md` | Добавить фирму/канал без SQL |
| U11 | `U11-obs.md` | Obs/metrics по workspace |
| U12 | `U12-docs-migration.md` | Docs, migration, rollback |

## Non-goals

- Переписывание Telegram-ядра и session key.
- Отдельный бот/токен на каждую фирму.
- LangGraph/CrewAI без доказанной дыр.
- Auto-ban без человека; cross-tenant memory.
- Глубокая интеграция Sixth Cup (backlog).
