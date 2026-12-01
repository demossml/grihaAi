# Workspaces (multi-firm / multi-channel)

> Модель данных, precedence и откат для мульти-workspace режима Griha.
> Реализация: U01–U05, U09–U11 (`docs/IMPLEMENTATION-NOTES-GRIHA-UNIVERSAL.md`).

## 1. Что такое workspace

**Workspace** = фирма/контур владельца (например «Cafe 67»). Один процесс Griha
по-прежнему обслуживает один bot token и один `~/.grish-ai`, но внутри него можно
держать несколько workspace и привязывать к ним Telegram-чаты/каналы/темы.

```
Workspace (cafe-67)
  ├── chat_bindings: -100… (6.7 Багратиона), -100… (ЦЕХ)
  ├── workspace_skills: cleaning-check=on, expenses=off   ← пусто = все skills
  └── topic_policies: thread 5 → require_mention=false     ← пусто = правила чата
```

Хранилище: `~/.grish-ai/workspaces.sqlite` (таблицы `workspaces`, `chat_bindings`,
`workspace_skills`, `topic_policies`). Отдельно от `documents.sqlite`,
`cleaning.sqlite` и `chat-setup.json` — они не мигрировались.

## 2. Precedence (что побеждает)

| Слой | Источник | Приоритет |
|---|---|---|
| Правила чата (пресеты, user rules) | `chat-setup.json` / `UserRulesService` | базовый |
| Правила темы форума | `topic_policies` (U02) | выше правил чата (последнее значение выигрывает) |
| Skills workspace | `workspace_skills` (U09) | ограничивает набор; `core` всегда включён |
| ACL (кто может читать/менять) | `UsersService` (`canManage`, `assertCanReadChat`) | не ослабляется ничем |
| Scope памяти | `workspace/scope.ts` (U03) | workspace — жёсткая граница |

Важно:

- Нет строк в `workspace_skills` → доступны **все** skills (legacy 1:1).
- Нет строки в `topic_policies` для темы → действуют правила чата.
- Чат без binding → `default` workspace; поведение 1:1 как раньше.
- `owner_digest` и `workspace_*` tools — только `owner`/`admin` (`canManage`), иначе deny.

## 3. Как добавить фирму/канал (5 шагов)

1. Добавить бота в рабочий чат или канал (права: читать сообщения; для модерации позже — удалять).
2. В ЛС боту: `workspace_create("Cafe 67")` → вернёт `id` (например `cafe-67`).
3. `workspace_bind_chat(chatId: "-100…", workspaceId: "cafe-67", chatTitle: "6.7 Багратиона")`.
4. (опц.) Ограничить skills: `workspace_skill_enable("cleaning-check")` / `workspace_skill_disable("sales-report")`.
5. (опц.) Настроить тему форума: `workspace_topic_policy_set(threadId: "5", rules: [{key: "require_mention", value: false}, {key: "cleaning_threads", value: "5"}, {key: "auto_reply_photos", value: true}])`.

Проверка: `workspace_list` (все workspace), `workspace_show("cafe-67")`,
`workspace_topic_policy_get` (политики тем текущего чата).

## 4. Миграция

- На старте `startBot()` вызывается `getWorkspaceService().migrateChats(...)`: все
  чаты из `chat-setup.json` идемпотентно привязываются к `default`. Session keys,
  `chat-setup.json` и данные чатов **не меняются**.
- Существующие установки после обновления работают как раньше: `default` workspace,
  все skills, правила только per-chat.
- Ручной шаг не нужен. Повторный запуск не создаёт дублей (`migrateChats` → 0).

## 5. Откат (rollback)

1. Остановить сервис.
2. Сделать копию: `cp ~/.grish-ai/workspaces.sqlite ~/.grish-ai/workspaces.sqlite.bak`.
3. Вариант A (мягкий): удалить только проблемные строки — `workspace_skills` /
   `topic_policies` (через tools `workspace_skill_*` / `workspace_topic_policy_delete`).
4. Вариант B (полный): удалить `workspaces.sqlite`. Все чаты вернутся к `default` и
   правилам per-chat; topic policies и skill allow-lists будут потеряны (поэтому копия).
5. Вариант C (без tools): убрать `apps/agent/.pi/extensions/workspace/` (tools
   исчезнут), `workspaces.sqlite` можно оставить — runtime его не читает без extension.
6. Проверить: бот отвечает в чате по правилам чата; `cleaning_check` работает.

Ничего в `documents.sqlite`, `cleaning.sqlite`, `chat-setup.json` откат не требует.

## 6. Non-goals и риски

| Non-goal | Почему |
|---|---|
| Авто-конвертация групп в forum | ломает историю/инвайты; делает владелец вручную |
| Миграция `memory.sqlite` под workspaceId | отдельная схема; пока память читается только по текущему чату |
| Авто-бан/мьют (модерация U06–U08) | высокий риск ложных банов; только пакет промптов, dry-run обязателен |
| Интеграция Sixth Cup (касса/склад) | backlog, вне scope MVP |
| Отдельный бот/токен на фирму | один процесс = один токен; вторая фирма = второй процесс |

| Риск | Митигация |
|---|---|
| Утечка контекста между фирмами | `scope.ts`: workspace обязателен, cross-workspace deny; digest только counts |
| Случайно «заглушить» чат политикой темы | правила темы видны через `workspace_topic_policy_get`; удаление возвращает правила чата |
| Дайджест показывает не то (архив выключен) | честные нули + «Данных за период нет.»; архив зависит от `listen_only`/пресета |
| Owner забыл `ownerUserId` | `canManage` вернёт false → все workspace tools deny (fail closed), настройки не портятся |
| Секреты в obs | события содержат только ids/флаги; тест `obs-events` запрещает поля text/token/apiKey |

## 7. Ссылки

- [RESEARCH-GRIHA-UNIVERSAL-SECRETARY.md](RESEARCH-GRIHA-UNIVERSAL-SECRETARY.md) — исследование и план U00–U12.
- [prompts/griha-universal/](prompts/griha-universal/) — исполняемый пакет промптов.
- [IMPLEMENTATION-NOTES-GRIHA-UNIVERSAL.md](IMPLEMENTATION-NOTES-GRIHA-UNIVERSAL.md) — что реально сделано.
