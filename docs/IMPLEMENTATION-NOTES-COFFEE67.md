# IMPLEMENTATION NOTES — Griha / кофейня 67

Серия `coffee67-griha-prompts`. Правила: [`prompts/coffee67/RULES-FOR-CODER-AGENT.md`](prompts/coffee67/RULES-FOR-CODER-AGENT.md).
Исследование: [`RESEARCH-COFFEE67-OPS-BOT.md`](RESEARCH-COFFEE67-OPS-BOT.md).

> Один промпт = один коммит/один результат. Красные тесты → стоп.
> После шага заполнить секцию Pxx: факты, тесты, риски, «готово/стоп».

---

## P00 — Инвентаризация рантайма (read-only)

**Статус:** выполнено 2026-12-01. Только чтение; код, конфиги и ключи не менялись, ключи не печатались.

### Среда и сервис

| Параметр | Значение |
|---|---|
| Хост | `macmini` (192.168.0.11), Linux, uptime 18 дней |
| Сервис | `griha-ai.service` (user unit), active с 2026-11-13 11:49 UTC, `NRestarts=0` |
| Процесс | `tsx apps/agent/src/bot.ts`, WorkingDirectory `~/grihaAi/apps/agent`, Node v22.22.2 |
| Память | ~150 MB (peak 414 MB) |
| Диск | 75% занято, свободно ~26 GB |
| Репозиторий на хосте | `main@dc4251f` (совпадает с локальным clone), **dirty**: 6 untracked файлов (отчёты/скрипт) |
| Self-update | будет **отказан**: dirty-tree check (`SystemUpdateService.dirtyFiles` → `git status --porcelain`) |
| Бэкапы | `griha-ai-backup.timer` **disabled**, `griha-ai-backup.service` inactive → бэкапов нет |

### Бот

- username: **`griha_ai_bot`** (из obs `gate.*.data.botUsername`).
- id: не подтверждён — прямой `getMe`/`getChat` с хоста не прошёл (connect timeout к 149.154.166.110 / 149.154.167.220).
- Privacy mode: **выключен** (косвенно: в 6.7 в архив попало 1195 обычных текстовых сообщений, а не только команды/reply).

### Конфигурация (значения секретов не выводились)

| Поле | Значение |
|---|---|
| `provider/model` | `deepseek / deepseek-v4-pro` |
| `models.main` | `deepseek / deepseek-v4-pro`, apiKey: **есть** |
| `models.vision` | `deepseek / deepseek-v4-flash-vision-exp`, apiKey: **есть** |
| `ownerUserId` | **не задан** |
| `aclMode` | не задан (при наличии legacy-whitelist → `closed`) |
| `telegram.allowedUserIds` | 2 |
| Флаги | `GRIHA_AGENT_RUNTIME=1`, `GRIHA_GENERATION_POLICY=1`, `GRIHA_FLASH_ROUTER=1` |
| Прокси | `HTTPS_PROXY/HTTP_PROXY` заданы, но `TELEGRAM_USE_PROXY` **не задан** → фактически direct+DoH (в логах `telegram-network discovered IPs`) |

### Группы (`~/.grish-ai/chat-setup.json`)

| chat_id | title | type | status | preset | topics (thread_id) | last seen | archive | expenses |
|---|---|---|---|---|---|---|---|---|
| `-5400215325` | **6.7 Багратиона** | **group** | active | listener | **нет** | 2026-11-16 14:45 UTC | 1406 | 187 / 1 394 187.84 ₽ |
| `-1003811950263` | ЦЕХ НИКОЛАЕВА | **supergroup** | active | listener | **да, thread 2** | 2026-12-01 15:29 UTC | 371 | 215 / 740 133.91 ₽ |
| `-5531702734` | Тест | group | active | listener | нет | 2026-09-13 | 5 | 2 / 507.99 ₽ |

- Все три чата — пресет **`listener`**, `scenario` не задан.
- **6.7 — обычная group, не supergroup**: forum topics технически недоступны без конвертации.
- В 6.7: 1195 text, 131 photo, 61 expense, 15 video, 4 document; `thread_id` нигде не встречается.
- В ЦЕХ: `thread_id=2` используется (242 archive, 204 expenses, 223 media) — темы реально работают.
- Ещё два старых следа: `-5239797479` «D и Криста» (4 фото в архиве, правила listener, но в активном chat-setup нет) и DM `5700958253` (6 записей).

### ACL / роли

- `users.json`: **2 пользователя, оба `role=user`** (`5700958253`, `572012316`); owner/admin отсутствуют.
- `ownerUserId` пуст → `resolveOwnerId` = `undefined`; `canManage` = false для обоих.
- Следствие: `/users`, `/groups`, callback-подтверждения и системные owner-действия недоступны; настройка групп возможна только через group-admin (chat-auth).
- Участники (Griha-роли): ЦЕХ — 1 owner + 4 member; 6.7 — 1 owner + 3 member.

### Vision / OCR

- Vision-конфиг присутствует (модель + ключ).
- OCR-статусы: ЦЕХ — `done` 215 / `failed` 19; 6.7 — `done` 189 / `failed` 22.
- `needs_review`: ЦЕХ 143, 6.7 180.
- 6.7: 187 расходов, из них **132 needs_review** → OCR/парсинг шумный. Фото уборки нельзя пускать в общий expense-ingest (P03 `cleaning_mode`).
- Live-smoke с реальным фото **не выполнялся** (нужно явное разрешение владельца).

### Медиа и хранение

- `~/.grish-ai/media`: **207 MB, 470 файлов**, retention отсутствует.
- `telegram_media`: ЦЕХ 234, 6.7 211, Тест 2, DM 24.
- `media_retry_jobs`: **dead 69** (ЦЕХ 41, 6.7 25, DM 3), done 155; причина — `connect timeout`.

### Наблюдаемость / сеть за 24ч

- obs: только ЦЕХ, 4 update (30.11) + 7 update (01.12), все `gate.block` reason=`listen_only`; отправок нет.
- journal: 189 строк; 5 `media failed`, 10 `connect timeout`, 10 `sticky IP ... reset`; `unhandled`/`send failed` = 0.
- Последний апдейт 6.7 — 2026-11-16; с тех пор тишина (бот неактивен там или удалён — подтвердить в P01).

### Чего не делали

- Не отправляли тестовые сообщения в рабочие чаты (smoke требует явного разрешения владельца).
- Не вызывали `getMe`/`getChat` успешно (connect timeout) — id бота и `is_forum` не подтверждены live.
- Не меняли код, конфиги, пресеты, users.json, БД, ключи.

### Блокеры

1. **P01 в 6.7 как есть невозможен**: группа не supergroup → forum topics недоступны. Нужна конвертация 6.7 в supergroup + включение тем (действие владельца) **или** P01 на «ЦЕХ НИКОЛАЕВА» (supergroup, thread 2) как тестбом.
2. **Нет bot-level owner/admin**: `ownerUserId` пуст, оба пользователя `role=user`; `/users`, `/groups`, confirm-эскалация недоступны. Для P01 не блокер (настройка через group-admin), для P05 — блокер.
3. **Live vision smoke не выполнен**: нужен ключ (есть) + разрешение владельца; сбой сети к Telegram усиливает неопределённость. Для P02 не блокер, для P03 live — нужен.
4. **6.7 не проявлял активности с 16.11**: не подтверждено, что бот всё ещё в группе; P01 должен начаться с тестового сообщения владельца.
5. **Операционные (не блокируют P01, но до пилота)**: backup timer disabled, dirty git (self-update откажет), 207 MB media без retention, 69 dead retry.

### Следующий шаг

**P01 — можно, но не в 6.7**:
- вариант A: владелец конвертирует 6.7 в supergroup и включает темы; затем P01;
- вариант B: P01 на «ЦЕХ НИКОЛАЕВА» (thread 2), затем перенос на 6.7.
P02 (pure) можно начинать параллельно уже сейчас.

---

## P01 — Форум + тема «Уборка» (smoke)

**Статус:** **пропущено** 2026-12-01 (по правилу «если 6.7 не forum — не конвертировать; smoke только если безопасно»).

### Факты
- 6.7 Багратиона: `chatType=group`, `thread_id` в архиве отсутствует → темы технически недоступны.
- ЦЕХ НИКОЛАЕВА: supergroup, `thread_id=2` — темы работают; smoke не отправлялся, чтобы не писать в рабочий чат без явного разрешения.
- Privacy mode: выключен (в архиве 6.7 — 1195 обычных текстов).

### Блокеры
- Для P01 нужна конвертация 6.7 в supergroup + включение тем (действие владельца) **или** согласованный тест в ЦЕХ.

### Следующий шаг
После действий владельца — P01; P02+ уже сделаны и от него не зависят.

---

## P02 — Домен «уборка»: pure

**Статус:** выполнено 2026-12-01.

### Факты
- Новые файлы: `apps/agent/src/services/cleaning/{types,prompt,validate,format}.ts`.
- Skill: `packages/skills/skills/cleaning-check/SKILL.md` (5 строк, без имён, `bad` только при явной грязи).
- Вердикты `ok|remarks|bad|unknown`; битый JSON → `unknown`; `bad` с confidence < 0.6 → `unknown`; `ok` с issues → `remarks`; issues ≤ 3.
- Зона из подписи приоритетнее модели; роль/смена без ФИО.
- Runtime/Telegram не подключались (по промпту).

### Тесты
- `cd apps/agent && GRIHA_OBS=0 npx tsx --test "tests/unit/cleaning/*.test.ts"` → **26 pass / 0 fail**.
- `npx tsc -p apps/agent/tsconfig.json --noEmit` → OK.

### Следующий шаг
P03

---

## P03 — Tool `cleaning_check` + хранение + cleaning_mode

**Статус:** выполнено 2026-12-01.

### Факты
- `apps/agent/src/services/cleaning/service.ts` — SQLite `~/.grish-ai/cleaning.sqlite`, таблица `cleaning_checks`, статусы `new|needs_review|escalated|confirmed|dismissed`.
- `run-check.ts` — оркестрация с инъекциями: download → vision → validate → format → record; дневной лимит 100/чат (MSK).
- Vision caller расширен обратно совместимо: `prompt`/`temperature` + массив изображений (альбом одним вызовом).
- Tool `cleaning_check` в `apps/agent/.pi/extensions/cleaning/index.ts`, добавлен в `SUB_SESSION_EXTENSIONS`.
- `cleaning_mode`/`cleaning_threads`: для фото `skipExtraction=true`, `ocrIngest=false`, `archive=false` (media сохраняется, expense не создаётся).
- `buildAlbumAgentMessage` теперь передаёт `telegram_file_id` каждого кадра.
- `DocumentsRepository.findMediaByFileId` — связь check → storage_key/file_unique_id (для P08).

### Тесты
- `cd apps/agent && GRIHA_OBS=0 npx tsx --test "tests/unit/cleaning/*.test.ts"` → **44 pass / 0 fail**.
- Регрессия: listener-media-pipeline, group-photo-vision, rule-presets, chat-policy, policy-per-chat → **106 pass / 0 fail**.
- `npx tsc -p apps/agent/tsconfig.json --noEmit` → OK.

### Риски
- Live vision smoke не выполнялся (нет разрешения владельца); проверено только unit-фейками.
- Альбом: один vision-вызов на все кадры; если провайдер не принимает multi-image, вернётся unknown (не bad).

### Следующий шаг
P05 (эскалация)

---

## P04 — Автоответ в теме (default OFF)

**Статус:** код и тесты готовы 2026-12-01; **на проде не включён** (правил нет).

### Факты
- `RulePreFilterInput`/`PrepareTurnInput` получили `threadId` + `isPhoto`; `TelegramBridge` заполняет их.
- Правила: `cleaning_threads` (csv thread id) + `auto_reply_photos=true`.
- Исключение снимает **только** `require_mention`; `listen_only`/`secretary`/pending/ACL обрабатываются раньше и не обходятся.
- Default OFF: ни один пресет/чат правил не содержит; включается только вручную.
- Контракт policy-per-chat зафиксирован тестом-исключением; docs обновлены.

### Тесты
- `cd apps/agent && GRIHA_OBS=0 npx tsx --test "tests/unit/cleaning/*.test.ts" "tests/unit/policy-per-chat-contract.test.ts" "tests/unit/group-runtime.test.ts"` → **101 pass / 0 fail**.
- `npx tsc -p apps/agent/tsconfig.json --noEmit` → OK.

### Риски
- Включать только после P09 и отдельной командой владельца; сейчас на боевых chat_id правил нет.

### Следующий шаг
P08 (retention)

---

## P05 — Эскалация владельцу

**Статус:** выполнено 2026-12-01.

### Факты
- `escalation.ts`: политика `off|dm|confirm` (default `dm`), `shouldEscalate` = `bad` или `unknown` с confidence < 0.5, дедуп по check id (`status=escalated`).
- `callback.ts`: `cl:<checkId>:confirm|dismiss` с `canManage`; `confirmed|dismissed`, edit сообщения.
- `notify.ts`: process-wide notifier; telegram-bot ставит sender на старте и снимает на stop.
- `TelegramBotController.sendNotify` расширен `inlineButtons`; `cleaningCallbackHandler` вызывается до generic ACL (guard внутри).
- Сообщение owner: зона/вердикт/пункты/группа/ссылка, **без имён**.
- Анти-спам: эскалация только при успешном vision (`outcome.ok`) и не более **10/чат/сутки** (`countEscalatedSince`). Сетевые сбои vision/download не эскалируются.
- Допущение: `ownerUserId` на проде пуст → получатель = `chatSetups[chatId].addedByUserId` (для 6.7 это `5700958253`). Точные шаги владельцу — в финальном отчёте.

### Тесты
- `cd apps/agent && GRIHA_OBS=0 npx tsx --test "tests/unit/cleaning/*.test.ts"` → **62 pass / 0 fail**.
- `npx tsc -p apps/agent/tsconfig.json --noEmit` → OK.

### Риски
- Если owner не запускал бота в ЛС, DM не дойдёт (Telegram не даёт писать первым) — фиксируется как `send-failed`.
- Эскалация unknown при сетевом сбое vision может быть частой; дедуп только по check id.

### Следующий шаг
P06

---

## P06 — Сводка за смену/день

**Статус:** выполнено 2026-12-01 (tool); cron script-job — отложен.

### Факты
- `summary.ts`: агрегация `cleaning_checks` (вердикты, needs_review, escalated, confirmed/dismissed, зоны), MSK-день (`startOfMskDay`), `parseDayRange`.
- Tool `cleaning_summary({chatId?,threadId?,from?,to?})` в cleaning extension; чужой чат — только `canManage`.
- Формат: 2 строки при пустом результате, 5–8 строк при данных; пустые секции не печатаются.
- Cron script-job не добавлялся (нет расписания от владельца и script-executor не требуется): tool можно вызывать вручную/через cron-agent job.

### Тесты
- `cd apps/agent && GRIHA_OBS=0 npx tsx --test "tests/unit/cleaning/*.test.ts"` → **68 pass / 0 fail**.
- `npx tsc -p apps/agent/tsconfig.json --noEmit` → OK.

### Следующий шаг
P09 (документ пилота) / P04 (код, OFF)

---

## P07 — Расписание слотов и «не сдали»

**Статус:** **пропущено** 2026-12-01 (нет утверждённого расписания от владельца).

### Факты
- Расписание (зоны/время/дни) не задано; таблицу `cleaning_schedule` и job не добавляли.
- `cleaning_summary`/`cleaning_checks` уже дают базу для «не сдали», когда расписание появится.

### Следующий шаг
Собрать у владельца слоты → отдельный P07.

---

## P08 — Retention 30 дней

**Статус:** код и тесты готовы 2026-12-01; на проде **ничего не удалялось** (dry-run).

### Факты
- `retention.ts`: `planCleaningRetention` + `applyCleaningRetention`; default `retentionDays=30`; dry-run default.
- Защита: если `file_unique_id` отсутствует или есть ссылки в `expense_documents`/`chat_archive` → `protect`.
- `DocumentsRepository`: `countExpenseRefsByFileUniqueId`, `countArchiveRefsByFileUniqueId`, `deleteMediaByStorageKey`.
- Tool `cleaning_retention({dryRun?,confirm?,retentionDays?})`, только owner/admin; удаление — `confirm=true` + `dryRun=false`.
- `cleaning_mode` не пишет `chat_archive` (P03), поэтому cleaning-блоб не держится архивной ссылкой; чеки защищены проверкой.

### Тесты
- `cd apps/agent && GRIHA_OBS=0 npx tsx --test "tests/unit/cleaning/*.test.ts"` → **82 pass / 0 fail**.
- Регрессия documents-service + media-storage → **23 pass / 0 fail**.
- `npx tsc -p apps/agent/tsconfig.json --noEmit` → OK.

### Риски
- Общий sha256-блоб: перед unlink проверяются ссылки; при отсутствии `file_unique_id` — protect.
- На проде tool не вызывался; фактическое удаление требует владельца.

### Следующий шаг
P09 (документ пилота)

---

## P09 — Пилот 3 дня + метрики

**Статус:** документ готов 2026-12-01; сам 3-дневный пилот **не проводился** (нужны сотрудники и владелец).

### Факты
- `docs/PILOT-COFFEE67-CLEANING.md`: инструкция сотруднику, 5-строчный формат, эскалация, план 3 дней, метрики, go/no-go, rollback, чеклист владельца.
- Цели: false positives по `bad` ≤ 20%, unknown ≤ 30%, 0 расходов из фото уборки.
- P04 в пилоте **выключен**; включать только после приёмки.

### Решение
- [ ] масштабировать
- [ ] править чек-лист (P02)
- [ ] не включать P04
- [ ] выключить
