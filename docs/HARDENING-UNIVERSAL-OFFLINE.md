# Offline hardening — универсальный multi-workspace Griha

> Прогон **без прода**: macmini, `~/.grish-ai` на сервере и рабочие Telegram-чаты не трогались.
> Основа: [RESEARCH-GRIHA-UNIVERSAL-SECRETARY.md](RESEARCH-GRIHA-UNIVERSAL-SECRETARY.md),
> [IMPLEMENTATION-NOTES-GRIHA-UNIVERSAL.md](IMPLEMENTATION-NOTES-GRIHA-UNIVERSAL.md),
> [WORKSPACES.md](WORKSPACES.md).

## H0 — Карта «дыр»: фича × покрытие × риск

| Фича | Покрыто unit | Нет интеграции | Риск при деплое |
|---|---|---|---|
| U01 Workspace registry + `migrateChats` | `workspace-service.test.ts` (create/bind/unbind/migrate/skills/slug) | нет прогона на реальном `chat-setup.json` (только фикстуры) | низкий: аддитивная БД, session keys не меняются; чаты без binding → `default` |
| U02 Topic policy (chat → topic) | `topic-policy.test.ts` (set/get/delete/merge soft-hard) | merge живёт в `telegram-bot/index.ts`, тестом не покрыт сам wiring | средний: неверный merge может «заглушить» тему/чат; лечится `workspace_topic_policy_delete` |
| U03 Scope guard | `scope.test.ts` (workspace/chat/thread, fail-closed) | memory (`memory.sqlite`) не тегирован workspaceId | средний: логическая изоляция есть, физической сегрегации памяти нет (non-goal U12) |
| U04 owner-daily-brief | `tests/unit/skills/owner-daily-brief.test.ts` (discovery, tools, формат, запреты) | нет прогона диктовки/голоса в живом ЛС | низкий: skill без side-effect, tools существующие |
| U05 `owner_digest` | `digest.test.ts` (агрегация, формат, deny, пустые нули, archived) | нет прогона в ЛС владельца с реальным `ownerUserId` | средний: пустой архив → нули; без ownerUserId → deny (fail closed) |
| U09 Skill allow-list | `skills.test.ts` (legacy=all, core always, фильтр) | фильтрация в `core-agent` не покрыта e2e (нет сессии агента) | низкий/средний: пустой список оставит только `core` — настраивается owner'ом осознанно |
| U10 Onboarding tools | `onboarding.test.ts` (create/bind/list/show, invalid, deny) | tools не вызывались в реальном Telegram (нет чата) | низкий: только owner/admin, chatId валидируется |
| U11 Obs | `obs-events.test.ts` (payload, запрещённые поля) | нет проверки JSONL-файла на диске сервера | низкий: события без ПДн |
| U06 Moderation v1 | — (нет кода) | — | **отложено**: auto-ban/мьют без dry-run, approval и audit-канала не реализуем в этом прогоне |
| U07 Moderation safety | — (нет кода) | — | **отложено**: зависит от U06 |
| U08 Client intake | — (нет кода) | — | **отложено**: нет кейса, ПДн-правил и SLA; есть `inbox-triage` |
| Cleaning (P02–P09) | отдельные suite (`tests/unit/cleaning*`, `group-photo-vision`, `vision-extractor`) | — | **не трогаем**; проверяется регрессией |
| Expenses / secretary / listener / session-key | существующие suite | — | **не трогаем**; проверяется полным прогоном |

**Решение по U06–U08:** не реализуем live moderation в этом прогоне. Максимум — типовой каркас
(`src/services/moderation/types.ts`, type-only) + инвариант-тест «live-действий нет». Любой реальный
`deleteMessage`/`restrictChatMember` потребует staging + явного включения владельцем.

## H1 — Интеграционные инварианты (offline)

Файл: `apps/agent/tests/unit/workspace/integration-invariants.test.ts` — реальные сервисы на temp SQLite,
без сети. Проверяет:

1. **Межфирменная изоляция:** два workspace, два binding → member получает deny на digest;
   owner видит оба workspace, только счётчики; `scopeAllows` не пускает записи чужого workspace.
2. **Topic policy:** тема T1 с `require_mention=false` обрабатывает сообщение без @, тема T2 —
   нет; вызов без `threadId` остаётся на правилах чата; удаление политики возвращает правило чата.
3. **Skill registry:** disable non-core skill в workspace → фильтр скрывает его, `core` остаётся,
   cleaning доступен по умолчанию (пока нет строк).
4. **Миграция:** повторный `migrateChats` → 0; `unbindChat` не удаляет архив (`documents.sqlite`
   не связан с `workspaces.sqlite`).
5. **Onboarding:** invalid chatId, дубликат slug, deny для non-`canManage` — без побочных эффектов.

## H2 — Фейковая Telegram-граница

- В коде **нет** `deleteMessage` / `restrictChatMember` / `banChatMember` (проверяется статически
  тестом `tests/unit/workspace/no-live-moderation.test.ts`).
- `src/services/moderation/types.ts` — только типы (dry-run/approval/audit/retry), без runtime-клиента.
- Следствие: dry-run по умолчанию = «ничего не вызывается», потому что вызывать нечего; approve-path
  и 429-backoff появятся вместе с U06 и обязаны идти через fake executor в тестах.

## H3 — Результаты оффлайн-прогона (2026-12-01 23:10 MSK)

Проверено на локальном клоне (MacBook), HEAD `6247184`, ветка `main` = origin/main.
Прод (Mac Mini) не трогался.

| Команда | Результат |
|---|---|
| `cd apps/agent && GRIHA_OBS=0 npx tsx --test "tests/**/*.test.ts"` | **1847 pass / 0 fail**, 401 suite (было 1838 → +9 новых инвариантов) |
| `npm run typecheck` | 23/23 задачи OK (turbo) |
| `npx eslint apps/agent/src/services/workspace apps/agent/src/services/moderation apps/agent/tests/unit/workspace` | exit 0 |
| Cleaning/vision отдельно: `tests/unit/cleaning/*`, `group-photo-vision`, `vision-extractor`, `vision/*` | **115 pass / 0 fail** |

Деплой-инварианты (read-only проверка в том же прогоне):

- `migrateChats` вызывается в `startBot` внутри `try/catch` (`workspace migration failed` в лог, старт не падает).
- Новый `apps/agent/.pi/extensions/workspace/index.ts` подхватывается glob из `.pi/settings.json`.
- `owner-daily-brief` и `cleaning-check` находятся `discoverSkills()`.
- В `src/services/workspace`, `src/services/moderation`, `.pi/extensions/workspace` нет
  `deleteMessage`/`restrictChatMember`/`banChatMember` и импортов `grammy`/`telegraf`/`node-telegram-bot-api`
  (только упоминание в комментарии `moderation/types.ts`; тест сканирует код без комментариев).
- `WorkspaceService.migrateChats` пишет только в `workspaces.sqlite`: session keys и `chat-setup.json` не меняются.

Новые файлы тестов:

- `apps/agent/tests/unit/workspace/integration-invariants.test.ts` — 5 инвариантов H1 (изоляция, topic policy, skills, миграция/unbind, onboarding).
- `apps/agent/tests/unit/workspace/no-live-moderation.test.ts` — 4 инварианта H2 (нет запрещённых вызовов/импортов, types-only каркас).

## H5 — Код-фиксы

Красных тестов, требующих правок ядра, не было. Изменения только аддитивные:
типы модерации (type-only) и два новых test-файла. `WorkspaceService`, `TopicPolicyService`,
`ownerDigest`, `onboarding`, cleaning/secretary/expenses/listener не менялись.

## H4 — Контракт «готовность к деплою» (offline must-pass)

- [x] Полный `cd apps/agent && GRIHA_OBS=0 npx tsx --test "tests/**/*.test.ts"` — 1847 pass / 0 fail.
- [x] `npm run typecheck` — все задачи зелёные.
- [x] `npx eslint` по затронутым путям — exit 0.
- [x] Cleaning suite — без регрессии (входит в полный прогон).
- [x] Нет live-модерации и нет вызовов Bot API из workspace/moderation кода.
- [x] Workspace-фичи по умолчанию не меняют поведение чатов (нет binding → `default`, все skills,
      правила per-chat).
- [x] Секреты не печатаются; новых секретов в коде нет.

### Нужен staging TG (блокирует prod, не блокирует offline merge)

1. Forum-топики на реальной супергруппе: конвертация `6.7 Багратиона` — вручную владельцем.
2. Права админа бота (читать сообщения; для будущей модерации — удалять/ограничивать).
3. `ownerUserId` в конфиге + `/start` владельца, проверка `canManage` в живом ЛС.
4. Проверка `owner_digest` на реальных данных (архив включён, есть расходы/уборка).
5. Прогон `workspace_topic_policy_set` на тестовой теме и откат через `..._delete`.
6. Модерация (U06–U08) — только после staging, с dry-run и audit-каналом.

## H6 — Как выкатить на Mac Mini (делает владелец, не агент)

Код на GitHub: ветка `main`, коммит с хардненингом — `84b9b39` (или новее).
Новых npm-зависимостей нет — `npm ci` не обязателен.

1. На Mac Mini: `cd <путь к grihaAi> && git status` — дерево должно быть чистым.
   Если есть локальные/untracked файлы, `/update` откажется (`DIRTY`): убрать их
   вручную (не удалять `~/.grish-ai`) или обновиться вручную.
2. Обновление: в ЛС боту `/update` (owner) — это `git fetch` + `merge --ff-only`
   + build + restart. Либо вручную: `git pull --ff-only origin main` и перезапуск
   тем способом, которым сервис запущен (`GRIHA_RESTART_CMD` / systemd / launchd).
3. Проверка после рестарта:
   - `/update status` — sha совпадает с `84b9b39`+, ветка `main`.
   - в логах нет `workspace migration failed` (миграция чатов в `default`);
   - создан `~/.grish-ai/workspaces.sqlite`;
   - бот отвечает в рабочем чате как раньше (правила per-chat, skills все);
   - `cleaning_check` в теме уборки работает как до обновления.
4. Первый шаг владельца в ЛС: `workspace_list` — должен показать `default`
   с привязанными чатами. Дальше `workspace_create` / `workspace_bind_chat`
   по мере надобности.
5. Откат: остановить, вернуть предыдущий sha (`git checkout <old>` или откат
   коммита), перезапустить; `workspaces.sqlite` можно оставить — без extension
   он не читается (см. [WORKSPACES.md](WORKSPACES.md) §5).

Важно: сам агент на Mac Mini ничего не запускает и не перезапускает — только владелец.
