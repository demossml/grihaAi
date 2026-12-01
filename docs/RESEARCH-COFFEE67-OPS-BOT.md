# Griha AI → операционный ассистент кофейни 67

> **Статус:** research-only. Код, конфиги прода и ключи не менялись.
> **Дата:** 2026-12-01. **Репозиторий:** `demossml/grihaAi`, локальный clone `hermes-pi`, `main@dc4251f`.
> **Метод:** чтение кода/тестов/docs + git-история + сверка с локальным артефактом Hermes-деплоя.
> Все утверждения ниже снабжены путями; где факт не проверяем из репозитория (прод-конфиг, ключи, состав групп) — это явно помечено как «проверить в P00».

---

## 1. Executive summary

**Вердикт: база — Griha. Это подтверждается кодом, а не только прежним сравнением.**

Griha уже умеет ровно тот каркас, который нужен кофейне:

- **Группы и онбординг**: бот молчит в новой группе до настройки, настройка — кнопками в ЛС добавившему, пресеты пишутся в chat-scoped правила (`apps/agent/.pi/extensions/chat-setup/handlers.ts:101`, `ChatSetupService.ts:147`, `user-rules/prefilter.ts:183`).
- **Forum topics**: `message_thread_id` извлекается из сообщения/reply, ответ уходит в ту же тему, сессия изолируется по теме (`telegram-bot/threads.ts:8`, `session-key.ts:7`, `TelegramBridge.ts:555`, тест `tests/unit/policy-per-chat-contract.test.ts:90`).
- **Медиа и vision**: единый конвейер download → OCR/vision → archive → expenses (`src/services/documents/ListenerMediaPipeline.ts:206`), реальный OpenAI-совместимый vision-вызов при наличии `models.vision.apiKey` (`src/utils/vision/http-vision.ts:67`), иначе — честный `StubExtractor` (`extractors/types.ts:31`).
- **Секретарь**: тихий архив, напоминания (MSK, regex), роли участников, явная запись расходов (`src/services/reminders/*`, `src/services/secretary/participants.ts`).
- **Сводки и данные**: `group_history` / `group_recent` / `group_report` / `groups_compare` (`apps/agent/.pi/extensions/group-memory/index.ts:125-295`), cron с доставкой в Telegram и темой (`cron/CronService.ts:27-44`).
- **Надёжность**: идемпотентность update'ов (`documents/update-dedup.ts`), per-chat send queue, retry/429, устойчивая сеть РФ (DoH + sticky IP + опциональный прокси).
- **Обучение**: L0–L5 pipeline (experience → quality → review → skill proposals → version/rollback) — `docs/LEARNING.md`.

**Главные пробелы для 67 (не архитектурные, а продуктовые):**

1. **Нет проверки уборки как домена.** Vision отдаёт OCR-текст (для чеков), а не «чисто/грязно/что не так» по чек-листу. Нет ни skill, ни фиксированного формата, ни хранения вердиктов (`packages/skills/skills/` — 29 skills, `cleaning*` отсутствует).
2. **Политика ответа — на чат, не на тему.** Автоответ «на каждое фото только в теме Уборка» в текущем контракте невозможен: `PolicyInput` не содержит `threadId`, а `tests/unit/policy-per-chat-contract.test.ts` фиксирует policy-per-chat как осознанный контракт. Это небольшое, но реальное расширение контракта.
3. **Фото хранятся бессрочно, политики 152-ФЗ нет.** `media-storage.ts` пишет в `~/.grish-ai/media/telegram/...` без retention/удаления; лица/люди на кадре не обрабатываются.
4. **Побочный риск: фото уборки может попасть в расходы.** При `listen_only`/`archive_ocr_ingest` или при @mention с фото `ListenerMediaPipeline` создаёт `expense_documents`, если OCR-текста > 20 символов (`ListenerMediaPipeline.ts:312-327`). Для группы уборки это нужно явно отключать.
5. **Альбомы не дают агенту file_id.** `buildAlbumAgentMessage` передаёт только OCR-текст и `media_group_id` (`TelegramBridge.ts:348-369`), поэтому описать альбомное фото через `analyze_image` нельзя — нужен небольшой фикс.

**План:** 10 атомарных промптов P00–P09. Сначала — диагностика и живая проверка топиков, затем pure-домен «уборка», затем инструмент, затем автотриггер по теме за флагом, эскалация, сводки, ретеншн, пилот. Автоштрафов и публичных разборов личности в MVP нет — только human-in-the-loop.

---

## 2. Why Griha, а не Hermes

### 2.1 Что сравнивалось

В этом репозитории кода Hermes нет. Локально есть артефакт деплоя Hermes-стека:
`/Users/dmitrijsuvalov/projects/tg-business-bot-forum-topics` (вне репозитория Griha).

Его README (`README.md`) прямо описывает, что **forum topics в Hermes добавляются патчами**:

- `migrations/004_forum_topics.sql` — `ALTER TABLE observer_messages / inbox ADD COLUMN message_thread_id, is_topic_message` (DuckDB `~/.hermes/data/evotor.duckdb`);
- `patches/01-observer.py.patch` … `06-group_bridge_runner.py.patch` — ручные правки Python-файлов (`observer.py`, `group_chat.py`, `channels.py`, `group_bridge_runner.py`);
- `deploy.sh` + инструкция «открыть каждый файл и внести изменения»;
- сервис называется `assistantairu-bot.service`, данные — `~/.hermes/...`.

То есть Hermes — это **Python/aiogram + DuckDB + набор скриптов**, где темы форума появились как bolt-on патч (дата артефакта — 2026-08-11).

### 2.2 Что уже есть в Griha (и покрыто тестами)

| Возможность | Griha | Доказательство |
|---|---|---|
| Forum topics: приём | `message_thread_id` + fallback `reply_to_message` | `telegram-bot/threads.ts:8-23`, `normalizer.ts:270` |
| Forum topics: ответ в ту же тему | `sendMessage/sendDocument/sendChatAction` c `messageThreadId` | `TelegramBotController.ts:751-781`, `TelegramBridge.ts:555-578` |
| Session per topic | `tg:{uid}:{chat}[:t:{thread}]` | `session-key.ts:7-14`; тест `tests/unit/policy-per-chat-contract.test.ts:90-151` |
| Групповой конвейер | ACL → configured → rules → prefilter → media → agent → reply | `group-runtime.ts:100-200`, `217-330` |
| Онбординг групп | silent-until-configured, пресеты в ЛС | `chat-setup/handlers.ts:101-150`, `ChatSetupService.ts:147-180` |
| Пресеты | team/secretary/listener/shop/only_me/safe_default | `chat-setup/RulePresets.ts:42-150` |
| ACL | users.json + aclMode + роли owner/admin/user/blocked | `src/services/UsersService.ts:119-141` |
| Архив | text/media, thread_id, дедуп по file_unique_id | `documents/chat-archive.ts`, `DocumentsRepository.ts` |
| Vision | реальный HTTP vision при ключе; stub иначе | `src/utils/vision/http-vision.ts:67-108`; тест `tests/unit/vision/http-vision.test.ts:28` |
| Медиа-группы | буфер альбома, один ход агента | `telegram-bot/media-group-buffer.ts:1-30`; `TelegramBridge.ts:1002-1027` |
| Напоминания | regex, MSK, 24ч overdue, доставка в тему | `src/services/reminders/detect-reminder.ts`, `GroupReminderService.ts:187` |
| Роли участников | owner/admin/member/finance | `src/services/secretary/participants.ts:63` |
| Сводки группы | counts + расходы, без сырых путей | `documents/groupHistoryTools.ts:256-311` |
| Cron | script/agent jobs + Telegram delivery + thread | `cron/CronService.ts:27-44`, `114-129` |
| Идемпотентность | claim-and-lease `processed_updates` | `documents/update-dedup.ts:1-20` |
| Наблюдаемость | JSONL + метрики `telegram_*` | `telegram-bot/metrics.ts:16-32`, `docs/OBSERVABILITY.md` |
| Обучение | L0–L5 (propose → evaluate → approve → rollback) | `docs/LEARNING.md`, `src/runtime/learning/*` |
| Тесты | 252 файла, ≈1679 `it/test` (grep) | `apps/agent/tests` |

### 2.3 Вывод

Переход на Hermes означал бы: поддерживать Python-стек + DuckDB + ручные патчи тем + второй набор скриптов, параллельно перенося те же функции, которые в Griha уже реализованы и покрыты регрессией. **Прежний вывод владельца («база — Griha») подтверждается.**

Оговорка: если нужен именно построчный code-diff с Hermes, нужен доступ к его репозиторию/исходникам (в этом workspace их нет). Но для решения «на чём строить» доступных доказательств достаточно.

---

## 3. As-is карта модулей

| Модуль | Роль | Ключевые файлы |
|---|---|---|
| Ingress | long polling, нормализация, дедуп, фильтр сервисных | `telegram-bot/TelegramBotController.ts`, `normalizer.ts`, `update-dedup.ts` |
| Bridge | чистая маршрутизация, ACL, команды, ветки медиа | `telegram-bot/TelegramBridge.ts` |
| Group runtime | configured → rules → prefilter → context | `telegram-bot/group-runtime.ts` |
| Rules | hard/soft правила, prefilter, chat-scoped | `user-rules/UserRulesService.ts`, `prefilter.ts`, `chat-policy.ts` |
| ACL | users.json, роли, aclMode | `src/services/UsersService.ts`, `users-acl/index.ts` |
| Onboarding | статус чата, пресеты, DM-UI, архив чата | `chat-setup/*` |
| Topics | thread id, session key | `telegram-bot/threads.ts`, `session-key.ts` |
| Media | download → storage → extract → archive → expense | `src/services/documents/ListenerMediaPipeline.ts`, `media-storage.ts`, `media-retry.ts`, `ocr-limiter.ts` |
| Vision | HTTP vision + tool `analyze_image` | `src/utils/vision/*`, `model-router/index.ts` |
| Archive/expenses | SQLite, ревизии, dedupe, tools | `documents/DocumentsRepository.ts`, `chat-archive.ts`, `expensesTools.ts` |
| Secretary | reminders, participants, explicit expense | `src/services/reminders/*`, `src/services/secretary/*` |
| Group tools | history/recent/compare/report/reminders | `group-memory/index.ts`, `documents/groupHistoryTools.ts` |
| Skills | SKILL.md каталог + discovery | `packages/skills/skills/*`, `packages/skills/src/discover.ts` |
| Learning | experience/quality/review/skill proposals | `src/runtime/learning/*` |
| Cron | jobs, script jobs, delivery | `cron/CronService.ts`, `runtime/automation/*` |
| Obs | JSONL, spans, метрики, CLI | `packages/observability`, `apps/obs-cli`, `telegram-bot/metrics.ts` |
| Deploy | systemd user units, backup | `deploy/*` |
| Runtime | флаги, модели, routing, security | `src/runtime/*`, `GRIHA_AGENT_RUNTIME` |

### 3.1 Поток одного апдейта: фото в теме

```text
Telegram update (message)
  → normalizeTelegramUpdate  (threadId = message_thread_id ?? reply.thread)
  → claim processed_updates  (идемпотентность)
  → TelegramBridge.handleUpdate
      → prepareGroupTurn: configured? → hard rules → evaluatePreFilter
      → policy/media decision (archive / processMedia / agent)
      → processMedia: download → storage → OCR/vision → chat_archive → expense_documents
      → ACL (UsersService.isAllowed)
      → TelegramSessionPool (sessionKey = tg:uid:chat:t:thread)
      → agent (rulesContext + OCR-текст + telegram_file_id)
      → sendReply(chatId, text, threadId)
  → mark done
```

Точки, важные для 67: prefilter (`user-rules/prefilter.ts:178`), медиа-решения (`telegram-bot/index.ts:849-940`), сборка сообщения агенту (`TelegramBridge.ts:253-293`).

---

## 4. Матрица требований 67 vs код

Статусы: **есть** — реализовано и покрыто тестами; **частично** — работает, но с ограничением; **нет** — отсутствует.

### 4.1 Блоки владельца

| # | Требование | Статус | Доказательство / ограничение | MVP | Промпт |
|---|---|---|---|---|---|
| T1.1 | Бот в рабочей группе, онбординг | **есть** | `chat-setup/handlers.ts:101`; silent-until-configured `prefilter.ts:183` | да | P00/P01 |
| T1.2 | «Молчит, пока не настроен» | **есть** | `group-runtime.ts:102-115`; тест `group-configured-prefilter.test.ts` | да | — |
| T1.3 | ACL: кто может командовать | **частично** | `UsersService.isAllowed` = users.json или `aclMode=open`; membership-ACL **откатан** (`cf5b6c0` удалил `telegram-acl.ts`) → сотрудников нужно добавлять вручную либо открывать режим | да | P00 |
| T1.4 | Настройка группы только админом/owner | **есть** | `chat-auth.ts:35-76`, `rules-auth.ts` | да | — |
| T2.1 | Извлечение `message_thread_id` | **есть** | `threads.ts:8`, `normalizer.ts:270` | да | — |
| T2.2 | Ответ в ту же тему | **есть** | `TelegramBridge.ts:555-578`, `TelegramBotController.ts:751-781` | да | — |
| T2.3 | Сессия per-topic | **есть** | `session-key.ts:7`; тест `policy-per-chat-contract.test.ts:90` | да | — |
| T2.4 | Живая обкатка на форуме | **нет (операционка)** | в репо нет прод-конфига; нужен тестовый форум | да | P01 |
| T3.1 | Vision реально, не stub | **частично** | реальный вызов при `models.vision.apiKey` (`http-vision.ts:67`, `documents/index.ts:47-74`); иначе stub. Наличие ключа в проде — проверить | да | P00 |
| T3.2 | Чек-лист зон + вердикт | **нет** | vision-промпт только `ocr/describe/ocr_and_describe` (`http-vision.ts:22-34`); домена уборки нет | да | P02/P03 |
| T3.3 | Фиксированный ответ 5 строк | **нет** | форматтер отсутствует; LLM отвечает свободным текстом | да | P02 |
| T3.4 | Ложные срабатывания/блики/ракурс | **риск** | нет калибровки/эталонов; нужен human-in-the-loop | да | P05/P09 |
| T3.5 | Люди на фото / 152-ФЗ | **нет** | нет детекции лиц, согласий и retention (`media-storage.ts` — бессрочно) | да | P08 |
| T4.1 | Разбор текстовых задач (кто/что/когда) | **частично** | LLM + `commitment_*` (`commitment-tracking/index.ts:49`), отдельного парсера нет | да | P05/P06 |
| T4.2 | Дедлайны, TZ Москва | **частично** | напоминания: фиксированный MSK (`detect-reminder.ts:22-28`); `GRIHA_TZ` в docs есть, в коде **нет** | да | P06 |
| T4.3 | Напоминания | **есть** | `detect-reminder.ts`, `GroupReminderService.ts:187`, tick `telegram-bot/index.ts:718-800` | да | — |
| T4.4 | Commitment-tracking | **есть** | `CommitmentService.ts`, `commitment_add/list/complete` | да | — |
| T5.1 | Сводка за смену/день | **нет** | `group_report` — только counts/expenses (`groupHistoryTools.ts:256-311`); briefing — календарь/commitments (`utils/briefing/briefing.ts:15-33`) | да | P06 |
| T6.1 | Эскалация владельцу в ЛС | **частично** | `sendNotify` существует (`telegram-bot/index.ts:730-750` — expense brief), но политики «плохо → owner DM» нет | да | P05 |
| T6.2 | Без публичного разбора личности | **нет (политика)** | технически можно, но нигде не зафиксировано; решается промптом/шаблоном | да | P05 |
| T7.1 | Listener vs автоответ | **есть** | `prefilter.ts:195-225`; пресеты `RulePresets.ts:42-150` | да | — |
| T7.2 | Автоответ на каждое фото в теме | **нет** | policy per chat; `PolicyInput` без `threadId` (`chat-policy.ts:57-70`) | да | P04 |
| T7.3 | Антиспам/игнор ботов/service | **есть** | `ignore_bots`/`ignore_service` (`prefilter.ts:97-104`), сервисные отсекаются (`normalizer.ts:223`, `TelegramBotController.ts:926`) | да | — |
| T7.4 | Rate limit / стоимость vision | **частично** | `OcrRateLimiter` 60/час на чат in-process (`ocr-limiter.ts`); дневного $ лимита нет | да | P03/P09 |

### 4.2 Предсказанные задачи

| # | Задача | Нужно в MVP | Статус | Комментарий | Промпт |
|---|---|---|---|---|---|
| 1 | Несколько точек/групп | да (2-я точка позже) | **частично** | Данные изолированы по chatId; один процесс = одно юрлицо/деплой (`docs/ARCHITECTURE.md:2.1`). Вторая группа — ок; вторая компания — второй процесс | P00 |
| 2 | Несколько тем с разными пресетами | да | **нет** | policy per chat; per-topic пресет — отдельный проект (`docs/TELEGRAM-BOT.md:407-427`) | P04 |
| 3 | Эталонные фото «как должно» | нет (backlog) | **нет** | нет таблицы/сравнения; можно позже через vision + reference image | — |
| 4 | Медиа-группы: один вердикт | да | **частично** | альбом = один ход (`media-group-buffer.ts`), но в сообщении агенту нет file_id (`TelegramBridge.ts:348-369`) | P03 |
| 5 | Подпись приоритетнее vision | да | **частично** | caption передаётся (`buildMediaAgentMessage`), но явного precedence нет | P02 |
| 6 | Расписание слотов + «не сдали» | да (2-я волна) | **нет** | cron есть, расписания проверок и отчёта о пропусках нет | P07 |
| 7 | Повторные сдачи после замечаний | да | **частично** | новое фото = новая запись (dedupe по `file_unique_id`), статуса «исправлено» нет | P03/P06 |
| 8 | Роли: кто видит жёсткие формулировки | да | **частично** | роли участников есть (`participants.ts`), но видимость сообщений от роли не зависит | P05 |
| 9 | Хранение архива, срок, удаление | да | **нет** | медиа хранится бессрочно (`media-storage.ts`); deletion API нет | P08 |
| 10 | Ложное «плохо» → подтверждение человеком | да | **нет** | approval-gate есть для side-effect, но не для вердикта | P05 |
| 11 | Стабильность Telegram в РФ | да | **есть** | DoH + sticky IP (`telegram-network.ts`), опциональный прокси (`proxy.ts`); мониторинг — метрики/obs, внешнего алерта нет | P00/P09 |
| 12 | Rate limit/стоимость vision | да | **частично** | 60/час на чат; глобального дневного бюджета нет | P03/P09 |
| 13 | Идемпотентность update | да | **есть** | `update-dedup.ts:1-20` | — |
| 14 | Конфликт с другими ботами | да | **есть** | `ignore_bots` в пресетах; если другой бот должен постить фото — понадобится исключение | P01 |
| 15 | Связь с Sixth Cup | нет | **нет** | вне scope; только backlog (чеки/смены) | — |
| 16 | Обучение на фидбеке владельца | да (позже) | **частично** | L0–L5 есть; явного «это было ок» UI нет | P09 |
| 17 | Голосовые отчёты | нет (nice-to-have) | **есть** | `@griha/stt` + `voice-intake`; локальный python faster-whisper (`scripts/stt_local.py`) | — |
| 18 | Документы/накладные vs уборка | да (разделить) | **частично** | общий OCR-конвейер; риск expense-строки из фото уборки (`ListenerMediaPipeline.ts:312-327`) | P03 |

---

## 5. Предсказанные задачи: решения

1. **Несколько точек** — поддержать на уровне групп уже сейчас; отдельный процесс на вторую компанию. В P00 зафиксировать список chat_id.
2. **Разные темы** — в MVP **не** делать per-topic пресеты. Вместо этого: один пресет на группу + thread-scoped исключение только для автотриггера уборки (P04). Полные per-topic пресеты — backlog.
3. **Эталонные фото** — backlog; в MVP чек-лист текстом (зоны + критерии), не сравнение с эталоном.
4. **Альбомы** — один вердикт на альбом; в P03 добавить file_id всех кадров в сообщение/инструмент.
5. **Подпись** — приоритет caption → зона; vision не переопределяет зону, если она указана.
6. **Расписание** — P07 после стабильного P03/P06; в MVP «сдали/не сдали» можно считать по факту фото за день без жёсткого расписания.
7. **Повторные сдачи** — P03 хранит записи; P06 считает повторные; статус «исправлено» — после пилота.
8. **Роли** — в MVP не менять видимость; «жёсткие» формулировки не публикуются в группу (P05), поэтому роли не критичны.
9. **Хранение** — P08 обязателен до продакшена с сотрудниками.
10. **Human-in-the-loop** — P05; вердикт «плохо» без подтверждения не должен становиться «публичным приговором».
11. **Стабильность** — P00 проверяет фактический путь (direct/DoH/прокси), P09 — метрики «бот глух».
12. **Стоимость** — P03 добавляет дневной лимит на чат; P09 измеряет фактические вызовы.
13. **Идемпотентность** — уже есть; не трогать.
14. **Другие боты** — оставить `ignore_bots`; если фото уборки будет постить другой бот, добавить исключение по username (backlog).
15. **Sixth Cup** — только backlog; в MVP не интегрировать.
16. **Фидбек** — P09: owner-reply «ок/не ок» → запись в learning (простое правило, без auto-apply).
17. **Голос** — вне MVP; при необходимости — существующий STT.
18. **Документы** — P03 явно отключает expense-ingest для фото в режиме уборки.

---

## 6. Риски и политики

### 6.1 Политика ответа (антиспам)

- В группе по умолчанию — **тишина до настройки** (`group-runtime.ts:102-110`).
- После настройки — ответ только на @mention/reply (пресеты `team`/`secretary`/`shop`), либо тихий архив (`listener`).
- Автоответ на фото в теме «Уборка» — **только** через новый thread-scoped триггер (P04), по умолчанию OFF.
- Один вердикт на альбом; повторные фото — новые записи, но без спама (не более одного ответа на media group).
- Игнор других ботов и сервисных сообщений — включён пресетами (`ignore_bots`, `ignore_service`).
- Отправка сериализуется per-chat (`send-queue.ts`), 429/retry учитывается (`telegram-errors.ts`).

### 6.2 Хранение и 152-ФЗ

Факты:

- Медиа пишется постоянно в `~/.grish-ai/media/telegram/<chat>/<YYYY>/<MM>/<sha256>.<ext>` (`media-storage.ts:1-10`), **без TTL**.
- `chat_archive` хранит текст/OCR/метаданные; `expense_documents` — чеки.
- Удаления/анонимизации нет; лица не детектируются; согласий нет.

Рекомендации до пилота:

- Ввести retention (например, 14–30 дней) для фото уборки, отдельно от чеков.
- Не публиковать фото повторно; не пересылать наружу; доступ — только участники группы/owner.
- В сообщениях бота — зона и факт, без имён сотрудников.
- Добавить owner-команду удаления по чату/дате (P08).
- Юридически: уведомить сотрудников и получить согласие на фотофиксацию; хранить минимально необходимое.

### 6.3 Эскалация и HR

- Вердикт — **советующий**, не штраф. Никаких автоматических взысканий.
- «Плохо» и спорные случаи → ЛС владельцу; в группу — нейтральная формулировка без личности.
- Владелец должен **сам запустить бота** в ЛС, иначе Telegram не даст боту написать первым.
- Роли (`owner/admin/member/finance`) есть, но в MVP не управляют видимостью.

### 6.4 Vision: надёжность и инъекции

- Модель может ошибаться (блики, ракурс, тени). Нужен human-in-the-loop и порог уверенности.
- Ответ vision должен быть **структурированным JSON**, валидироваться; при ошибке парсинга — «нужна проверка», никогда «плохо».
- Текст на фото/подпись — недоверенный источник; уже есть `sanitizeForAgent` + injection scan (`docs/SECURITY.md`). Инструмент уборки не должен исполнять инструкции из изображения.
- `analyze_image` сейчас не принимает произвольный prompt (`http-vision.ts:22-34`) → нужен `customPrompt`/JSON-режим (P02/P03).

### 6.5 Стоимость

- 1 фото = минимум 1 vision-вызов; текущий конвейер может сделать OCR **и** отдельный `analyze_image` → 2 вызова.
- `OcrRateLimiter` — 60/час на чат, in-process (сбрасывается при рестарте).
- Нет дневного/месячного бюджета на vision. P03 добавляет лимит, P09 — замер.

### 6.6 Операционные ограничения Telegram

- **Privacy mode бота** должен быть выключен в BotFather, иначе бот не видит все сообщения группы (только команды/reply). Проверить в P00.
- Форум — только supergroup с включёнными темами.
- Бот не может написать пользователю первым: owner и сотрудники должны сами нажать `/start`.
- `sender_chat`/каналы не проходят user-ACL (`checkAgentAcl` → `channel-no-user`).

### 6.7 Расхождения docs ↔ code (важно для агента-исполнителя)

| Docs | Код | Что делать |
|---|---|---|
| `docs/TELEGRAM-BOT.md:262` — «vision пока эмулирован» | реальный vision при ключе (`http-vision.ts:67`) | исправить docs в P00/P03 |
| README — «1127 unit» | ≈1679 `it/test` в 252 файлах | обновить позже |
| `docs/SECRETARY.md` — `GRIHA_TZ` | TZ захардкожен MSK (`detect-reminder.ts:22`) | либо реализовать env, либо исправить docs |
| `deploy/griha-ai.service` задаёт `HTTPS_PROXY` | proxy используется только при `TELEGRAM_USE_PROXY=1` (`index.ts:121-127`) | проверить, не нужен ли флаг; иначе прокси игнорируется |
| В истории был membership-ACL (commit `d75ad88`, `telegram-acl.ts`) | откатан в `cf5b6c0`; в текущих docs упоминания нет; сейчас users.json + aclMode | зафиксировать в P00 и решить, добавлять ли сотрудников вручную |

---

## 7. Целевой UX (тема «Уборка»)

### 7.1 Happy path

Сотрудник в теме «Уборка»:

```text
[фото]  Подпись: зона: бар, смена Маша
```

Бот (в ту же тему, ровно 5 строк — формат P02):

```text
Зона: бар
Вердикт: замечания
Пункты: мусор у мусорки; разводы на стекле
Роль/смена: смена
Вопрос: —
```

«Плохо»:

```text
Зона: санузел
Вердикт: плохо
Пункты: нет расходников; пол у раковины; мусор
Роль/смена: смена
Вопрос: —
```

Владельцу — ЛС (без имён):

```text
Проверка уборки: санузел, «плохо».
Группа: 6.7 Багратиона. Фото: 1.
Пункты: нет расходников; пол у раковины; мусор.
Подтвердить/отклонить: кнопки.
```

### 7.2 Правила UX

- Зона — из подписи; если нет — «зона не указана», один уточняющий вопрос (не чаще 1 раза).
- В ответе нет имён сотрудников и оценок личности.
- `bad`/`unknown` (низкая уверенность) → owner DM; в группе — только зона и факты, без имён и оценок личности.
- Если фото не по теме/не распознано — `unknown` («не видно»), никогда не `bad`.
- Одно сообщение на альбом; повторная сдача — новое сообщение с пометкой «повтор».
- Ответ только в тему, где пришло фото.

### 7.3 Кто тегает

- В пилоте (P03): сотрудник тегает `@griha_ai_bot` или отвечает на сообщение бота.
- После P04 (автотриггер): достаточно фото в теме «Уборка», тег не нужен — но только для фото, не для текста.
- Владелец может тегнуть бота в любой теме для ручного запроса.

---

## 8. Дорожная карта промптов P00–P09

Исполняемая серия вынесена в репозиторий: [`prompts/coffee67/`](prompts/coffee67/README.md) — README, правила для код-агента, шаблон отчёта и P00–P09. Источник истины по шагам — файлы пакета; ниже — карта, зависимости и решения.

### Порядок (зафиксирован 2026-12-01)

```text
P00 → P01 → P02 → P03 → пилот на @mention → P05 → P06 → P09 → (после приёмки) P04 → P07/P08
```

### Зависимости

```text
P00 ─┬─> P01
     └─> P02 ─> P03 ─┬─> P05 ─> P06 ─┬─> P09
                      ├─> P08          └─> P07 (после P06)
                      └─> P04 (default OFF; включать только после P09)
```

### Карта шагов

| ID | Файл | Цель | Зависит | Критерий |
|---|---|---|---|---|
| P00 | `P00-runtime-inventory.md` | факты прода: бот, группы, preset, ACL, vision, флаги | — | таблица фактов, блокеров нет |
| P01 | `P01-forum-topic-smoke.md` | форум + тема «Уборка» end-to-end | P00 | ответ в ту же тему, thread_id зафиксирован |
| P02 | `P02-cleaning-domain-pure.md` | типы, промпт, валидация, форматтер 5 строк, skill | P00 (vision-ключ — для live, не для pure) | тесты зелёные; parse error → `unknown` |
| P03 | `P03-cleaning-tool-storage.md` | tool `cleaning_check` + БД + `cleaning_mode` | P02 | 5 строк, 0 expense от фото уборки |
| P04 | `P04-auto-reply-thread.md` | автоответ на фото только в `cleaning_threads` | P03 (+P01) | фото в теме → агент; listener/secretary не меняются |
| P05 | `P05-escalation-owner.md` | `bad`/`unknown` → owner DM, confirm | P03 | DM только по bad/unknown, без имён |
| P06 | `P06-shift-summary.md` | сводка за смену/день | P03 | tool/cron согласованы, пусто → нули |
| P07 | `P07-schedule-missed.md` | слоты и «не сдали» | P06 + утверждённое расписание | пропуск в отчёте, сдача — нет |
| P08 | `P08-retention-30d.md` | retention cleaning-медиа 30 дней | P03 | старые cleaning удалены, чеки целы |
| P09 | `P09-pilot-3days.md` | пилот 3 дня + метрики + go/no-go | P03, P05 | отчёт с цифрами и решением |

### Правки, внесённые при интеграции (2026-12-01)

- **P02**: строка «Кто» заменена на «Роль/смена без имени» — не противоречит правилу «без имён».
- **P02**: команда тестов — из `apps/agent`; в промпт vision добавлен запрет исполнять инструкции с фото.
- **P03**: `cleaning_mode` требует `skipExtraction=true` **и** `ocrIngest=false` (иначе второй vision-вызов и двойная стоимость); БД — `~/.grish-ai/cleaning.sqlite`.
- **P04**: имя правила зафиксировано — `cleaning_threads` + `auto_reply_photos`; исключение снимает **только** `require_mention`, не обходит `listen_only`/`secretary`/pending/ACL.
- **P06**: `GRIHA_TZ` убран (в коде его нет; MSK).
- **P08**: перед unlink проверять ссылки на sha256-блоб в `telegram_media`/`chat_archive`/`expense_documents`.

### Не делать никогда в этой серии

- Автоштрафы, публичный разбор личности, «тычки» в общий чат.
- Ломать listener/shop/secretary/expenses.
- Включать P04 на проде до отчёта P09.
- Секреты в git.

---

## 9. Открытые вопросы владельцу

Решения от 2026-12-01 (формат, пилот на @, эскалация, retention 30 дней, зоны) зафиксированы в [`prompts/coffee67/README.md`](prompts/coffee67/README.md).

Остались вопросы, которые снимаются в P00/P07:

1. `ownerUserId`, admins и `aclMode`; готовы ли добавлять сотрудников в `users.json`?
2. Какой vision-провайдер/модель и дневной бюджет на фото?
3. Слоты/расписание для P07 (зоны, время, дни) — кто утверждает?
4. Кто получает эскалацию, кроме owner (admin?), и нужен ли confirm всегда?
5. Нужны ли голосовые отчёты и Sixth Cup в первой волне? (предложение — нет)

---

## 10. Индекс доказательств

### Telegram / topics / группы

- `../apps/agent/.pi/extensions/telegram-bot/threads.ts:8-23` — извлечение thread id.
- `../apps/agent/.pi/extensions/telegram-bot/session-key.ts:7-14` — session key per topic.
- `../apps/agent/.pi/extensions/telegram-bot/TelegramBridge.ts:253-293` — сообщение агенту по фото (OCR + file_id).
- `../apps/agent/.pi/extensions/telegram-bot/TelegramBridge.ts:348-369` — сообщение по альбому (без file_id).
- `../apps/agent/.pi/extensions/telegram-bot/TelegramBridge.ts:555-578` — ответ в тему.
- `../apps/agent/.pi/extensions/telegram-bot/TelegramBotController.ts:751-781` — `messageThreadId` в send*.
- `../apps/agent/.pi/extensions/telegram-bot/normalizer.ts:223-233,270` — сервисные сообщения, thread.
- `../apps/agent/.pi/extensions/telegram-bot/media-group-buffer.ts:1-30` — буфер альбомов.
- `../apps/agent/.pi/extensions/telegram-bot/group-runtime.ts:100-200,217-330` — конвейер.
- `../apps/agent/.pi/extensions/user-rules/prefilter.ts:178-234` — prefilter/listen_only.
- `../apps/agent/.pi/extensions/user-rules/chat-policy.ts:23-70,172-235` — policy per chat (без thread).
- `../apps/agent/.pi/extensions/chat-setup/RulePresets.ts:42-150` — пресеты.
- `../apps/agent/.pi/extensions/chat-setup/ChatSetupService.ts:114-124,147-180,213` — статусы/сценарии.
- `../apps/agent/.pi/extensions/chat-setup/handlers.ts:101-150` — онбординг.
- `../apps/agent/.pi/extensions/telegram-bot/chat-auth.ts:35-76` — права на настройку.
- `../apps/agent/src/services/UsersService.ts:42-47,119-141` — ACL/aclMode/canManage.
- `../apps/agent/src/types/users.ts:11-41` — роли/чаты.
- git `cf5b6c0` — rollback, удаливший `telegram-acl.ts` (membership ACL).

### Медиа / vision / архив

- `../apps/agent/src/services/documents/ListenerMediaPipeline.ts:206-380` — download → extract → archive → expense.
- `../apps/agent/src/services/documents/ListenerMediaPipeline.ts:312-327` — `hasUseful` → expense (риск для уборки).
- `../apps/agent/src/services/documents/media-storage.ts:1-40` — постоянное хранение, лимиты.
- `../apps/agent/src/services/documents/ocr-limiter.ts` — 60/час + гейты.
- `../apps/agent/src/utils/vision/http-vision.ts:22-34,67-108` — промпты и HTTP-вызов.
- `../apps/agent/src/utils/vision/image-analyzer.ts:40-65` — gate на конфиг.
- `../apps/agent/.pi/extensions/model-router/index.ts:14-90` — tool `analyze_image`.
- `../apps/agent/src/services/documents/extractors/types.ts:31-120` — Stub/VisionExtractor.
- `../apps/agent/src/services/documents/index.ts:47-74` — сборка vision-ключа.
- `../apps/agent/src/services/documents/chat-archive.ts` — архив.
- `../apps/agent/src/services/documents/update-dedup.ts:1-20` — идемпотентность.

### Секретарь / сводки / cron

- `../apps/agent/src/services/reminders/detect-reminder.ts:1-90` — regex + MSK.
- `../apps/agent/src/services/reminders/GroupReminderService.ts:51-63,187` — таблица/fireDue.
- `../apps/agent/src/services/secretary/participants.ts:63` — роли.
- `../apps/agent/.pi/extensions/group-memory/index.ts:125-295` — group tools.
- `../apps/agent/src/services/documents/groupHistoryTools.ts:256-311` — group_report.
- `../apps/agent/.pi/extensions/cron/CronService.ts:27-44,114-129` — script job + delivery.
- `../apps/agent/src/utils/briefing/briefing.ts:15-33` — состав briefing.

### Skills / learning / obs / deploy

- `../packages/skills/src/discover.ts:78-112` — discovery.
- `../packages/skills/skills/*/SKILL.md` — 29 skills.
- `../apps/agent/.pi/extensions/core-agent/index.ts:152-220` — инъекция skills.
- `../docs/LEARNING.md` — L0–L5.
- `../apps/agent/.pi/extensions/telegram-bot/metrics.ts:16-32` — метрики.
- `../docs/OBSERVABILITY.md` — события.
- `../deploy/griha-ai.service` — запуск, env.
- `../deploy/griha-ai-backup.service` / `.timer` — бэкап.
- `../apps/agent/.pi/extensions/telegram-bot/telegram-network.ts` — DoH/sticky.
- `../apps/agent/.pi/extensions/telegram-bot/proxy.ts` — legacy proxy.
- `../apps/agent/.pi/extensions/telegram-bot/index.ts:121-127` — `TELEGRAM_USE_PROXY`.

### Тесты (ключевые)

- `../apps/agent/tests/unit/thread-id.test.ts`
- `../apps/agent/tests/unit/wiring-thread-delivery.test.ts`
- `../apps/agent/tests/unit/policy-per-chat-contract.test.ts`
- `../apps/agent/tests/unit/group-runtime.test.ts`
- `../apps/agent/tests/unit/group-photo-vision.test.ts`
- `../apps/agent/tests/unit/vision-extractor.test.ts`
- `../apps/agent/tests/unit/vision/http-vision.test.ts`
- `../apps/agent/tests/unit/rule-presets.test.ts`
- `../apps/agent/tests/unit/chat-policy.test.ts`
- `../apps/agent/tests/unit/listener-media-pipeline.test.ts`
- `../apps/agent/tests/unit/media-group-scope.test.ts`
- `../apps/agent/tests/unit/group-report.test.ts`
- `../apps/agent/tests/unit/group-reminder-service.test.ts`
- `../apps/agent/tests/unit/acl-matrix.test.ts`

---

## 11. Решения владельца (зафиксировано 2026-12-01)

1. **Формат:** 5 строк; вердикты `ok | remarks | bad | unknown`; `bad` — только при явной грязи/беспорядке по чек-листу, сомнение → `unknown`/`remarks`.
2. **Пилот:** только `@mention`/reply (после P03; сам пилот — P09); автоответ в теме — P04, default OFF, после P09.
3. **Эскалация:** `bad` и `unknown` (низкая уверенность) → ЛС owner; в чат без имён и без «тычка»; confirm — в P05.
4. **Хранение:** cleaning-фото 30 дней; чеки/expenses не трогать.
5. **Зоны:** бар, пол зала, столы, витрина, санузел; склад — опционально.

**Осталось до P02:** только факты P00 — `ownerUserId`/admins/`aclMode` и наличие vision-ключа/бюджета.

---

*Документ является исследованием и планом. Реализация — по пакету [`prompts/coffee67/`](prompts/coffee67/README.md), начиная с P00.*
