# Серия промптов: Griha → операционный бот кофейни 67 (уборка)

Репозиторий: `demossml/grihaAi`  
Исследование: [`../../RESEARCH-COFFEE67-OPS-BOT.md`](../../RESEARCH-COFFEE67-OPS-BOT.md)  
База: **Griha**, не Hermes.

## Решения владельца (зафиксировано 2026-12-01)

1. **Формат:** 5 строк; вердикты `ok | remarks | bad | unknown`. `bad` только при явной грязи/беспорядке по чек-листу; сомнение → `unknown` или `remarks`.
2. **Пилот ответа:** только `@mention` или reply (после P03; сам пилот — P09). Автоответ в теме «Уборка» — после пилота (P04, default OFF).
3. **Эскалация:** `bad` и `unknown` (низкая уверенность) → ЛС owner; в чат без имён и без «тычка»; confirm в P05.
4. **Хранение:** cleaning-фото **30 дней**; чеки/expenses не трогать.
5. **Зоны:** бар, пол зала, столы, витрина, санузел (склад — опционально).

## Порядок

Один промпт = один коммит/один результат. Красные тесты → стоп.  
P00 → P01 → P02 → P03 → (пилот на @) → P05 → P06 → P09 → только потом P04 → P07/P08 по необходимости.

| ID | Файл | Суть |
|----|------|------|
| P00 | `P00-runtime-inventory.md` | Диагностика рантайма |
| P01 | `P01-forum-topic-smoke.md` | Форум + тема Уборка |
| P02 | `P02-cleaning-domain-pure.md` | Pure домен + форматтер |
| P03 | `P03-cleaning-tool-storage.md` | Tool + БД + cleaning_mode |
| P04 | `P04-auto-reply-thread.md` | Автоответ в теме (flag OFF) |
| P05 | `P05-escalation-owner.md` | Эскалация owner |
| P06 | `P06-shift-summary.md` | Сводка за смену |
| P07 | `P07-schedule-missed.md` | Слоты / не сдали |
| P08 | `P08-retention-30d.md` | Retention 30 дней |
| P09 | `P09-pilot-3days.md` | Пилот + метрики |

Правила агента: `RULES-FOR-CODER-AGENT.md`.  
Отчёт после каждого: [`../../IMPLEMENTATION-NOTES-COFFEE67.md`](../../IMPLEMENTATION-NOTES-COFFEE67.md) (секция Pxx).

## Не делать никогда в этой серии

- Автоштрафы, публичный разбор личности, «тычки» в общий чат.
- Ломать listener/shop/secretary/expenses.
- Включать P04 на прод до отчёта P09.
- Секреты в git.
