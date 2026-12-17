# 02. Каталог настроек и переключателей

Каталог — единый контракт между дизайном и бэкендом. Каждая строка имеет стабильный `id` (для API и аудита), человеческий заголовок, описание-эффект, тип контрола, значение по умолчанию, область действия и привязку к существующим данным Griha AI.

## 1. Модель настройки

```ts
export interface EffectiveSetting<T = unknown> {
  id: string;                 // стабильный ключ, напр. "chat.require_mention"
  label: string;              // "Отвечать только по @упоминанию или reply"
  description: string;        // что изменится
  group: string;              // раздел UI
  scope: "global" | "chat";
  type: "toggle" | "select" | "segmented" | "number" | "duration" | "multiselect" | "readonly";
  value: T;                   // эффективное значение
  defaultValue: T;
  source: "default" | "global" | "preset" | "chat" | "policy" | "system";
  sourceLabel: string;        // "Как у Гриши", "Сценарий «Секретарь»", "Ваше изменение"
  overridable: boolean;       // можно ли переопределить в чате
  overridden: boolean;        // значение задано для этого чата/глобально
  locked?: boolean;           // hard-правило или системный инвариант
  lockedReason?: string;
  risk: "low" | "medium" | "high";
  requiresRestart?: boolean;
  options?: Array<{ value: string; label: string; description?: string }>;
  dependsOn?: string[];
  implemented: "existing" | "api-extend" | "planned";
}
```

Правила:
- `overridden=true` и `source==="chat"` → показываем «Вернуть как у всех» и текущее унаследованное значение в подсказке.
- `locked=true` → переключатель disabled, подпись-причина (например, «Задаётся жёстким правилом сценария»).
- Любая настройка с `requiresRestart=true` после сохранения показывает баннер «Применится после перезапуска».
- `implemented` не показывается пользователю; используется командой для планирования.

## 2. Глобальные настройки ассистента («Гриша»)

Источник: `~/.grish-ai/config.json` (`SettingsProvider`, `apps/api/src/settings.ts`). Существующие поля отмечены `existing`, остальные требуют расширения API.

| ID | Название | Контрол | Дефолт | Эффект | Существующий ключ / статус |
|---|---|---|---|---|---|
| `assistant.style.tone` | Тон общения | segmented: Деловой / Нейтральный / Дружелюбный | `neutral` | Как Гриша формулирует ответы | `style.tone` (`business/neutral/friendly`) — существующий |
| `assistant.style.length` | Длина ответа | segmented: Кратко / Сбалансированно / Подробно | `balanced` | Объём ответов | `style.length` (`short/balanced/detailed`) — существующий |
| `assistant.style.language` | Язык | select: Авто / Русский / English | `auto` | Язык ответов | `style.language` (`auto/ru/en`) — существующий |
| `assistant.style.emoji` | Эмодзи | segmented: Без / Немного / Обычно | `normal` | Использование эмодзи | `style.emoji` (`none/low/normal`) — существующий |
| `assistant.style.address` | Обращение | segmented: На «ты» / На «вы» | `you` | Форма обращения | `style.address` (`you/formal`) — существующий |
| `assistant.profile` | Профиль/роль | text (до 80) | пусто | Дополнительный контекст личности | `profile` — существующий |
| `assistant.model.main.provider` | Провайдер | select | текущий | Где работает основная модель | `provider` + `models.main` — существующий; требует проверки ключа |
| `assistant.model.main.model` | Основная модель | text/select | текущий | Основная модель ответов | `model` — существующий |
| `assistant.model.vision` | Vision-модель | readonly/select | — | OCR и анализ изображений | `models.vision` — существующий, UI нужен |
| `assistant.model.learning` | Learning-модель | readonly/select | — | Извлечение опыта/уроков | `models.learning` — существующий, UI нужен |
| `assistant.documents.provider` | Документы/OCR | segmented: Заглушка / Vision | `stub` | Реальное OCR или заглушка | `documents.provider` — существующий |
| `assistant.documents.defaultCurrency` | Валюта по умолчанию | select/код | `RUB` | Валюта чеков/расходов | `documents.defaultCurrency` — существующий |
| `assistant.acl.mode` | Доступ пользователей | segmented: Только одобренные / Открытый | `closed` при владельце | Кто может пользоваться ботом | `aclMode` (`closed/open`) — существующий; менять только с подтверждением |
| `assistant.owner.userId` | Владелец | readonly/controlled | — | Telegram ID владельца | `ownerUserId` — существующий; изменение только через подтверждение и перезапуск |
| `assistant.secrets.*` | Секреты | readonly-бейджи «настроен/нет» | — | Показывает наличие ключей без значения | `secrets.*` — существующий |
| `assistant.tools.*` | Инструменты | toggles | по умолчанию включено доступное | Какие возможности может использовать Гриша | **api-extend**: нужна модель разрешённых инструментов/сценариев |
| `assistant.memory.personal` | Личная память | toggle | вкл | Помнить предпочтения владельца | **api-extend** |
| `assistant.memory.groupDefault` | Память групп по умолчанию | select: Выкл / Решения / Полная | `decisions_only` | Режим для новых групп | `group-memory` — есть режим на чат, глобального дефолта нет → api-extend |
| `assistant.memory.requireConfirm` | Спрашивать перед записью | toggle | выкл | Подтверждать сохранение памяти | **api-extend** (`memoryWriteNeedsApproval` уже есть в runtime) |
| `assistant.approvals.threshold` | Требовать подтверждение с риска | segmented: Средний / Высокий / Критический | `medium` | Порог риска для approval | runtime `ApprovalPolicy.approvalThreshold` — есть; API нужно |
| `assistant.approvals.ttlMinutes` | Срок жизни подтверждения | number (мин) | 30 | Через сколько запрос истекает | **api-extend** |
| `assistant.learning.collect` | Собирать опыт | toggle | вкл | Анализировать диалоги для уроков | runtime learning — **api-extend** |
| `assistant.learning.autoApply` | Применять уроки автоматически | toggle | **выкл** | Обновлять поведение без ревью | **api-extend**, высокий риск |
| `assistant.limits.messagesPerMinute` | Сообщений в минуту | number | — | Защита от флуда | **api-extend** |
| `assistant.limits.dailyCost` | Дневной лимит стоимости | number/валюта | — | Предупреждение/остановка | **api-extend** |
| `assistant.privacy.redactPii` | Скрывать персональные данные | toggle | вкл | Не отправлять лишние PII провайдеру | **api-extend** |

## 3. Настройки группы / чата

Источник: `telegram.sqlite` (`chats`, `chat_policy`, `user_rules`), `chat-setup.json` (legacy), `group-memory.sqlite`, `moderation.sqlite`, `handoffs.sqlite`. Пресеты: `apps/agent/.pi/extensions/chat-setup/RulePresets.ts`.

### 3.1. Состояние и режим чата

| ID | Название | Контрол | Значения | Эффект | Источник |
|---|---|---|---|---|---|
| `chat.status` | Статус | readonly/segment | `pending`, `active`, `archived`, `disabled` | Активна / ждёт настройки / архив / отключена | `chats.status` — существующий |
| `chat.visibility` | Как отвечает в группе | segmented | `Только по обращению` (`mentions_only`), `Свободно в группе` (`shared_group`), `Только наблюдать` (`archive_only`) | Основной режим участия | `chats.visibility_mode` — существующий; `shared_group` требует прав бота |
| `chat.responseMode` | Кто/как вызывает | readonly/derived | `never`, `mention`, `reply`, `mention_or_reply`, `always` | Итоговый режим ответа; вычисляется из правил и видимости | `ChatPolicyEngine` + rules — существующий, показывать как derived |

Пояснение для `visibility`:
- **Только по обращению** — Гриша отвечает, когда его упомянули или ответили на его сообщение; остальное игнорирует (может архивировать, если включено).
- **Свободно в группе** — отвечает на сообщения участников; требует прав администратора или отключённого privacy mode, иначе показывать баннер «Нужны права».
- **Только наблюдать** — не отвечает, может архивировать сообщения/медиа; агент не вызывается.

### 3.2. Переключатели поведения (User Rules)

| ID / ключ | Название | Дефолт (safe_default) | Эффект | Тип / риск |
|---|---|---|---|---|
| `chat.require_mention` / `require_mention` | Отвечать только по @упоминанию или reply | `true` | Не отвечает, пока не позовут | toggle, medium |
| `chat.reply_to_bot` / `reply_to_bot` | Отвечать на reply к сообщениям Гриши | `true` | Reply на Гришу считается обращением | toggle, low |
| `chat.ignore_bots` / `ignore_bots` | Игнорировать других ботов | `true` | Сообщения ботов не вызывают агента | toggle, low |
| `chat.ignore_service` / `ignore_service` | Игнорировать сервисные сообщения | `true` | Вход/выход/закрепления не вызывают агента | toggle, low |
| `chat.ignore_other_mention` / `ignore_if_other_mention` | Не отвечать, если упомянут другого | `true` | «@ivan сделай» не вызывает Гришу | toggle, low |
| `chat.listen_only` / `listen_only` | Только слушать (не отвечать) | `false` | Слушатель: архивирует, но не отвечает | toggle, medium |
| `chat.only_my_messages` / `only_my_messages` | Отвечать только владельцу | `false` | Только сообщения `only_my_messages_user_id` | toggle, medium |
| `chat.only_my_messages_user_id` | Кто владелец | derived/user | actorId | ID того, кому разрешено | readonly при `only_my`; иначе api-extend |
| `chat.language_mirror` / `language_mirror` | Отвечать на языке участника | `true` | Язык ответа подстраивается | toggle, low |
| `chat.style` / `style` | Стиль в группе | `concise` | Официальный / Краткий (`formal` / `concise` - значения, которые понимает `formatSoftRulesForPrompt`) | segmented, low |
| `chat.length` / `length` | Длина ответа в группе | `balanced` | Кратко/средне/подробно | segmented, low |
| `chat.memory_write` / `memory_write` | Сохранять решения и договорённости | `true` (preset) / завис. | Включает запись в память группы | toggle, medium |
| `chat.no_hallucinate_data` / `no_hallucinate_data` | Не выдумывать цифры и данные | `true` (team/shop) | Запрет на предположения при отсутствии данных | toggle, low |
| `chat.archive_media` / `archive_media` | Архивировать медиа | `false` | Сохранять фото/документы/голос | toggle, medium |
| `chat.archive_ocr_ingest` / `archive_ocr_ingest` | OCR для архива | `false` | Распознавать документы/фото | toggle, medium |
| `chat.notify_poor_ocr` / `notify_poor_ocr` | Сообщать о плохом OCR | `false` | Уведомлять владельца о неудачном OCR | toggle, low |
| `chat.notify_expense_brief` / `notify_expense_brief` | Уведомлять о расходах | зависит | Краткая сводка расходов | api-extend (если нужно UI) |
| `chat.auto_reminders` / `auto_reminders` | Автонапоминания | зависит | Напоминания по follow-up | api-extend |
| `chat.profile` / `agent_profile` | Профиль группы | пусто | Роль/персона для группы | select, low |
| `chat.customRules` | Кастомные текстовые правила | — | Свободный текст правил | text CRUD — существующий (`/rules`) |

Примечание: в существующем `ChatPolicyEngine` `require_mention=false` при `listen_only=false` даёт режим `always` (отвечать на все сообщения). Это потенциально опасно: в UI при выключении `require_mention` показываем предупреждение «Гриша будет отвечать на все сообщения участников» и требуем подтверждения (особенно в группах с большим числом участников).

### 3.3. Пресеты (сценарии)

| Пресет | Название | Описание | Ключевое поведение | Правила (существующие) |
|---|---|---|---|---|
| `safe_default` | Безопасный режим | До настройки: только @mention и reply | Молчит без обращения | require_mention=true, reply_to_bot=true, ignore_bots/service/other=true, listen_only=false, only_my=false, language_mirror=true |
| `team` | Участник команды | Отвечает по @/reply, деловой стиль, кратко | Формальный, краткий, помнит | + style=formal, length=short, memory_write=true, no_hallucinate_data=true |
| `secretary` | Секретарь в группе | По @/reply, запоминает, кратко | Секретарь | + style=concise, length=short, memory_write=true (как в коде; UI показывает «Краткий») |
| `listener` | Слушатель | Архивирует всё, отвечает только по @ | Архив + OCR | listen_only=true, archive_media=true, archive_ocr_ingest=true, require_mention=true, reply_to_bot=true, memory_write=true |
| `shop` | Магазин / API | Только по @, без выдуманных цифр, кратко | Формальный, без памяти | require_mention=true, no_hallucinate_data=true, style=formal, length=short, memory_write=false |
| `only_me` | Только мои сообщения | Отвечает только владельцу | Только владелец | require_mention=false, reply_to_bot=true, only_my_messages=true, only_my_messages_user_id=<actor>, style=concise |
| — | Настроить самому | Ручная конфигурация | Без пресета | `presetId` пустой; правила — пользовательские |

Правила смены пресета:
- Выбор пресета показывает diff «Это изменит: …» и применяет его к чату; ручные переопределения заменяются (или, если пользователь выбрал «оставить мои настройки» — не поддерживается в v1, чтобы не смешивать модели; чётко писать в подтверждении).
- Если после пресета меняли правила, показываем «Сценарий изменён вручную» и две кнопки: «Вернуть правила сценария» (сброс) и «Сменить сценарий».
- `presetMarkerKey` используется для восстановления при старте; UI не показывает технические ключи.

### 3.4. Hard vs soft правила

- `hard` — жёсткое правило (из пресета/настройки); отображается с бейджем «Жёсткое правило», его изменение — «переопределение», показываем предупреждение.
- `soft` — рекомендация/стиль; может быть переопределено пользователем.
- В UI не смешивать: в списке правил groups показывать секцию «Основное поведение» (hard) и «Стиль и память» (soft).

## 4. Модерация

Источник: `moderation.sqlite` (`moderation_rules`, `moderation_decisions`, `moderation_audit`) — существующий сервис `ModerationService`.

| ID | Название | Контрол | Значения | Дефолт |
|---|---|---|---|---|
| `moderation.mode` | Режим модерации | segmented | `off` / `observe` (dry-run) / `ask` (предлагать) / `auto` (live, если executor подключён) | `off` |
| `moderation.rule.links` | Ссылки | toggle + pattern/action | вкл/выкл, действие `delete`/`restrict`/`notify_owner` | выкл |
| `moderation.rule.flood` | Флуд | toggle + threshold + windowSeconds + action | напр. 5 сообщений / 10 сек | выкл |
| `moderation.rule.keyword` | Ключевые слова / regex | toggle + pattern + action | шаблон | выкл |
| `moderation.automation` | Автоматические действия | readonly/disabled до подключения live executor | — | выкл |

Поведение:
- `observe`: создаёт `ModerationDecision` с `dryRun=true`, ничего не выполняет, показывает в «Входящих» как наблюдение.
- `ask`: создаёт `dryRun=true` и ждёт решения владельца; после подтверждения может выполнить, только если executor доступен.
- `auto`: требует дополнительного подтверждения при включении; даже тогда ограничено правилами и audit.
- В UI карточка модерации не показывает текст сообщения (в текущей модели он не хранится) — только причину, пользователя, время, чат, действие.
- Действия: `delete`, `restrict`, `notify_owner`; статусы `queued/approved/rejected/executed/failed`.

## 5. Память

Источник: `group-memory.sqlite` (`group_memory_settings`, `group_memory_items`).

| ID | Название | Контрол | Значения | Дефолт |
|---|---|---|---|---|
| `chat.memory.mode` | Режим памяти | segmented | `off` / `decisions_only` / `full` | `decisions_only` |
| `memory.kind.decision` | Решения | toggle/readonly | decision | вкл |
| `memory.kind.question` | Открытые вопросы | toggle/readonly | question | вкл |
| `memory.kind.follow_up` | Follow-up | toggle/readonly | follow_up | вкл |
| `memory.kind.note` | Заметки | toggle/readonly | note (только `full`) | выкл |
| `memory.statuses` | Статусы записей | actions | confirmed, candidate, open, answered, done, cancelled, superseded | — |

Действия владельца: `Подтвердить` (confirmed), `В архив/Отменить` (cancelled/superseded), `Удалить` (физическое удаление — api-extend; сейчас статус). Обязательно предупреждение: «Удаление необратимо».

## 6. Approvals (подтверждения)

| ID | Название | Контрол | Значения | Дефолт |
|---|---|---|---|---|
| `approvals.threshold` | Подтверждать действия с риска | segmented | medium / high / critical | medium |
| `approvals.ttl` | Срок жизни запроса | number | 5–120 мин | 30 |
| `approvals.actions` | Что требует подтверждения | toggles | удаление файлов, отправка сообщений/файлов наружу, изменение правил, доступ к памяти, внешние вызовы | по risk-политике |

Правила:
- Approval привязан к `actionHash` (инструмент + канонические аргументы + чат + актор). Изменение аргументов → новый запрос.
- UI показывает: что, где, аргументы, риск, срок, «что произойдёт».
- Статусы: `pending → approved | denied | expired | cancelled`. Повторное использование запрещено.
- Уведомление о запросе — в Telegram и в «Входящих».

## 7. Входящие, обучение, handoff

| Область | Сущности / статусы | Экран |
|---|---|---|
| Learning proposals | `pending / approved / rejected` (API `/api/learning/proposals/:id/:action`) | Входящие → Обучение |
| Moderation decisions | `queued / approved / rejected / executed / failed` | Входящие → Модерация |
| Handoffs | `open / assigned / resolved / closed / overdue` | Входящие → Handoff |
| Approvals | `pending / approved / denied / expired / cancelled` | Входящие → Подтверждения |
| Alerts/диагностика | провал провайдера, конфликт настроек, event буфера | Главная → Требует внимания |

## 8. Интеграции и Telegram-настройки

| ID | Название | Контрол | Примечание |
|---|---|---|---|
| `tg.topics` | Темы в личке | toggle | `TelegramSettingsService` (`hasTopicsEnabled`, `hasTopicSidebar`, `allowsUsersToCreateTopics`) |
| `tg.privacy` | Читать все сообщения группы (privacy mode off) | toggle + предупреждение | `canReadAllGroupMessages`; нужно для `shared_group` |
| `tg.callback` | Режим callback | segmented `default/auto/inline` | `callback_query_mode` |
| `tg.guest` | Guest queries | toggle | `supportsGuestQueries` |
| `tg.business` | Business connections | toggle | `canConnectToBusiness` |
| `tg.managed` | Managed bots | toggle | `canManageBots` |
| `tg.widgets` | HTML-виджеты | readonly: «Недоступно в production» | `GRIHA_TG_WIDGETS` / Telegram block |
| `tg.miniApp.url` | URL Mini App | readonly | `GRIHA_MINI_APP_URL` |
| `tg.miniApp.route` | Раздел по умолчанию | readonly | `GRIHA_MINI_APP_STARTAPP` |
| `integration.*` | OAuth-коннекторы/MCP/календарь | toggles/connect | статус `connected/not_connected/requires_setup`; секреты не показывать |

## 9. Приоритеты и наследование (кратко)

```
1. Системные инварианты безопасности (owner-only, секреты, archive_only не отвечает)
2. Явное переопределение чата (chat override / explicit policy)
3. Правила сценария (preset)
4. Глобальные настройки ассистента (config.json)
5. Системные значения по умолчанию
```

Для каждой настройки в API возвращается `source` и `sourceLabel`. При вычислении `visibility` и `only_my_messages` учитывать capabilities чата: если `shared_group` недоступен — вернуть `locked` с причиной и предложенным действием.

## 10. Что уже есть в коде и чего не хватает

**Есть:**
- `apps/api/src/settings.ts`: style, provider/model, documents, aclMode, ownerUserId, profile, secrets-бейджи, память (список/статусы), группы, диагностика, аудит.
- `telegram.sqlite`: chats, status, visibility, scenario, presetId, rules (user_rules), policy, history, pairing.
- `ChatPolicyEngine`: детерминированная логика ответа/архива/упоминаний.
- `RulePresets`: пресеты и правила.
- `GroupMemoryService`: режимы памяти и элементы.
- `ModerationService`: правила/решения/аудит, dry-run по умолчанию.
- `TelegramSettingsService`, `TelegramMiniAppService`.

**Нужно добавить (api-extend):**
- единый `GET /api/mini/chats/:id/effective` (value + source + locked для всех настроек);
- `PATCH /api/mini/chats/:id/settings` с ревизиями и аудитом по каждому ключу;
- пресет-применение с preview/diff;
- симулятор (`POST .../simulate`), использующий `evaluatePolicy`;
- CRUD настроек ассистента (tools/memory/approvals/learning/limits) поверх config/feature-флагов;
- профиль owner и экран `Входящие` (агрегация approvals/moderation/learning/handoff);
- списки/CRUD модерации и handoff, виджеты/отчёты;
- `initData`-аутентификация и owner-gate для `/api/mini/*` (сейчас `/api/settings` использует API key/scoped token).
