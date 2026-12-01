# U02 — Policy per chat + per topic

## Цель
Добавить topic-level override правил; default = per chat (контракт сохраняется).

## Зависимости
U01

## Зона
- `apps/agent/src/services/workspace/TopicPolicyService.ts` (SQLite `topic_policies`).
- `apps/agent/.pi/extensions/telegram-bot/group-runtime.ts` — merge chat + topic rules.
- `user-rules/prefilter.ts` — без изменения семантики.
- Тесты `tests/unit/workspace/topic-policy.test.ts`.

## Сделать
1. `get(chatId, threadId)` → synthetic `UserRule[]`; `set/delete/list`.
2. Merge: chat rules first, topic rules last (последнее значение выигрывает).
3. `prepareGroupTurn` принимает `threadId` в `getHardRules/getSoftRules` (optional).
4. Пустой topic policy → 1:1.
5. Docs: обновить scope-таблицу.

## Не делать
- Ломать `policy-per-chat-contract`; менять presets.
- Делать policy per user.

## Тесты
Топик переопределяет `require_mention=false`, другой топик — нет; default чат — как раньше.

## Критерий готово
Тесты зелёные; существующие contract-тесты проходят.

## Стоп
Если merge требует переписать `RulePreFilterInput` ломающе → стоп, аддитивные optional поля.
