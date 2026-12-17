# 03. Бизнес-логика, алгоритмы, API и этапность

## 1. Архитектурная схема

```
Telegram Mini App (WebView)
  │  initData (подпись Telegram)
  ▼
Mini App API (Hono / Node)
  ├─ AuthGate: validateInitData -> user -> role -> owner-only check
  ├─ Read model: effective settings, chats, memory, inbox, diagnostics
  ├─ Command handlers: update settings, apply preset, rule CRUD, simulate
  └─ Repositories (single write path, audit)
       ├─ config.json (assistant settings, ACL, owner)
       ├─ telegram.sqlite (chats, chat_policy, user_rules, members, events)
       ├─ group-memory.sqlite (settings, items)
       ├─ moderation.sqlite (rules, decisions, audit)
       ├─ approvals.sqlite / events / learning
       └─ settings-audit.jsonl
  ▲
Telegram Bot (grammy/pi runtime) — использует те же репозитории/резолвер настроек
```

Принципы:
- **Один write-path** на сущность. Mini App не пишет в файлы напрямую; все изменения идут через сервисы с валидацией, проверкой прав и аудитом.
- **Единый резолвер эффективных настроек** используют и бот, и Mini App, и симулятор. Не должно быть второй формулы поведения только для UI.
- **Read model** для UI собирается на сервере; клиент не склеивает сырые данные из разных таблиц.

## 2. Доступ и аутентификация

### 2.1. Проверка Telegram initData

1. Клиент открывается в Telegram и передаёт `window.Telegram.WebApp.initData` (query string).
2. Сервер получает `POST /api/mini/auth/telegram` с `{ initData }`.
3. Проверка:
   - `initData` не пуст; содержит `user`, `auth_date`, `hash`, `signature` (если есть);
   - вычисляется `HMAC-SHA256(bot_token, data_check_string)` по официальному алгоритму Telegram; сравнение constant-time;
   - `auth_date` не старше 5 минут (настраиваемо; для долгих сессий — refresh через `WebApp.initData` или повторное открытие);
   - `user.id` парсится в число;
   - «свежесть» проверяется по серверному времени;
   - проверка `start_param` не даёт прав; это только подсказка маршрута.
4. Проверка роли:
   - этап 1: `user.id === ownerUserId` (или в allowlist владельцев) → `role=owner`;
   - иначе 403 `not_owner` (или экран отказа);
   - если `initData` отсутствует/невалиден → 401 `initdata_invalid`.
5. Выдаётся сессия: подписанный HttpOnly cookie (SameSite=Lax/Strict, Secure) или короткоживущий Bearer JWT в памяти Mini App. Рекомендация: HttpOnly cookie с CSRF-токеном; для Telegram WebView cookie работает, но надёжнее — подписанный session token в Authorization, хранимый в памяти (`sessionStorage`), чтобы не зависеть от third-party cookie. Дизайн не должен показывать токен.
6. При каждом `/api/mini/*` сервер проверяет сессию + роль + актуальность owner-allowlist. Смена владельца инвалидирует старые сессии.

### 2.2. Матрица прав

| Действие | owner | admin (позже) | manager (позже) | member | viewer |
|---|---|---|---|---|---|
| Открыть Mini App | ✅ | ✅ | ✅ | ✅ | ✅ |
| Видеть все чаты | ✅ | ✅ | только назначенные | только свои | только свои |
| Менять глобальные настройки ассистента | ✅ | — | — | — | — |
| Менять настройки конкретной группы | ✅ | ✅ | ✅ (если назначена) | — | — |
| Менять владельца/ACL/секреты | ✅ | — | — | — | — |
| Подтверждать approvals | ✅ | если разрешено | если разрешено | — | — |
| Выполнять live-модерацию | ✅ | ✅ | только предложенную | — | — |
| Видеть аудит | ✅ | ✅ | ограниченно | — | — |
| Удалять память | ✅ | ✅ (чат) | — | — | — |

На этапе 1 в коде проверяется только `owner`; остальные строки — задел, не показывать фальшивые элементы управления.

### 2.3. Защита от обхода

- Прямое открытие `https://.../#/griha` в браузере без Telegram → клиент пытается `auth`, получает 401 → экран «Откройте через Telegram».
- Нельзя разрешать доступ по query-параметру `userId`/`owner=1`.
- `startapp` нормализуется: только `[A-Za-z0-9_-]`; неизвестный код → Главная.
- Все опасные операции требуют серверной проверки роли; UI-скрытие кнопок не заменяет проверку.
- CORS: только origin Mini App; CSRF-токен для cookie-сессий; rate limiting на auth и mutate-эндпоинты.

## 3. Эффективные настройки

### 3.1. Приоритет

```
effective(chat, key):
  1. systemInvariant(key)              # безопасность, owner-only, archive_only -> no reply
  2. chatOverride(chat, key)           # явное значение чата / chat_policy
  3. presetValue(chat.presetId, key)   # hard/soft правила сценария
  4. globalSetting(key)                # config.json / настройки ассистента
  5. default(key)                      # безопасный дефолт
```

Особенности:
- `visibility` — отдельное поле `chats.visibility_mode` (не правило), но участвует в итоговой политике: `archive_only` всегда запрещает ответ, даже если `require_mention=false`; `shared_group` блокируется без capability.
- `require_mention`, `reply_to_bot`, `ignore_*` маппятся в `TelegramPolicySnapshot` через существующий `rulesToEffectivePolicy`; дизайн-резолвер должен использовать его, а не дублировать.
- Если в `chat_policy` есть явный snapshot — он имеет приоритет над набором правил (как сейчас в `rulesToEffectivePolicy`: `if (overrides.explicit) return ...`). В UI такой чат помечается «Настроено вручную (расширенная политика)», а не «Сценарий X».
- Противоречия: `listen_only=true` + `only_my=false` + `require_mention=false` → `listen_only` побеждает и ответов нет; UI показывает предупреждение о конфликте и объясняет итог.
- `only_my_messages=true` без `only_my_messages_user_id` в legacy-префильтре блокирует всех (`only-from`). UI не позволяет включить `only_my` без выбранного пользователя (автоматически подставляет владельца), а если данные пришли из legacy — показывает предупреждение и кнопку «Указать владельца».

### 3.2. Алгоритм резолвера

```ts
function resolveEffectiveSettings(chat: ChatRecord, rules: UserRule[], global: GlobalSettings): EffectiveSetting[] {
  const base = presetRules(chat.presetId) ?? [];
  const byKey = mergeRules(base, rules); // последнее по priority/updatedAt побеждает
  const out: EffectiveSetting[] = [];
  for (const def of SETTINGS_CATALOG) {
    const sys = systemInvariant(def.id, chat);
    if (sys) { out.push({...def, value: sys.value, source: "system", locked: true, lockedReason: sys.reason}); continue; }
    const chatVal = explicitChatOverride(def.id, chat, byKey);
    if (chatVal !== undefined) { out.push({...def, ...chatVal, source: "chat", overridden: true}); continue; }
    const presetVal = presetValue(chat.presetId, def.id, base);
    if (presetVal !== undefined) { out.push({...def, ...presetVal, source: "preset"}); continue; }
    const g = globalValue(def.id, global);
    if (g !== undefined) { out.push({...def, ...g, source: "global"}); continue; }
    out.push({...def, value: def.defaultValue, source: "default"});
  }
  return out;
}
```

Каждое значение возвращается с `source`, `sourceLabel`, `overridden`, `locked`. UI никогда не выводит источник сам.

### 3.3. Сохранение переключателя

```
PATCH /api/mini/chats/:chatId/settings
{
  "revision": "abc123",
  "changes": [{ "id": "chat.require_mention", "value": false }]
}
```

Алгоритм сервера:
1. Проверить сессию/роль; чат принадлежит доступному workspace; сессия не истекла.
2. Проверить `revision` (optimistic lock). Не совпала → 409 `{error:"revision_conflict", currentRevision, effective}`.
3. Для каждого изменения: валидация типа/значения; проверка `locked==true` → 422 `setting_locked`; проверка зависимостей; оценка риска.
4. Прочитать before (эффективные значения), записать в репозиторий (user_rules override / chat_policy / config), записать audit-событие (actor, chatId, key, before, after, source=mini-app, timestamp).
5. Пересчитать эффективные настройки; вернуть `{ok, revision, changed, effective, requiresRestart, undoToken}`.
6. Для `requiresRestart` — не перезапускать процесс самим; вернуть флаг, UI показывает баннер и (если есть supervisor API) кнопку.
7. Undo: `POST /api/mini/undo` с `undoToken` в течение 60 сек; создаёт обратное изменение с отдельной записью аудита (не удаляет историю).

Клиент:
- Оптимистично меняет значение; блокирует повторный тап по тому же ключу до ответа; при ошибке возвращает before и показывает сообщение рядом с переключателем + toast.
- При 409 предлагает «Обновить» и не затирает данные молча.
- Все изменения — в локальную ленту «Последние изменения» и в аудит.

## 4. Симулятор поведения

`POST /api/mini/chats/:chatId/simulate`  
Вход:
```json
{
  "text": "@griha какие решения приняли?",
  "fromUserId": "123",
  "botMentioned": true,
  "repliedToBot": false,
  "fromIsBot": false,
  "isService": false,
  "startsWithOtherMention": false,
  "contentKind": "text"
}
```
Сервер строит `TelegramPolicyInput` (с `groupConfigured`, `botCanReadAll`, `botIsAdmin` из capabilities), берёт эффективную политику чата и вызывает `evaluatePolicy`. Возвращает:

```json
{
  "decision": "reply",           // reply | silent | archive | blocked
  "reason": "agent",             // agent | require_mention | visibility-needs-admin | ...
  "steps": [
    {"id":"status","ok":true,"label":"Группа активна"},
    {"id":"visibility","ok":true,"label":"Только по обращению"},
    {"id":"mention","ok":true,"label":"Гришу упомянули"},
    {"id":"rules","ok":true,"label":"Правила разрешают ответ"},
    {"id":"moderation","ok":true,"label":"Модерация не сработала"},
    {"id":"result","ok":true,"label":"Гриша ответит"}
  ],
  "explanation": "Гриша ответит, потому что его упомянули и правила чата это разрешают.",
  "usedSettings": [{"id":"chat.visibility","value":"mentions_only","source":"chat"}, ...]
}
```

UI переводит `reason` в человеческую фразу (словарь ниже). Симулятор не вызывает LLM, не отправляет сообщение, не меняет состояние.

Словарь причин отказа:
| reason | Текст для пользователя |
|---|---|
| `require_mention` | Гришу не упомянули, и это не ответ на его сообщение |
| `visibility-needs-admin` | В режиме «Свободно в группе» нужны права администратора или отключённый privacy mode |
| `group-not-configured` | Группа ещё не настроена |
| `chat-not-configured` | Чат не активирован |
| `bot-ignored` | Сообщение от бота, а боты игнорируются |
| `service-ignored` | Сервисное сообщение игнорируется |
| `other-mention` | В сообщении упомянут другой пользователь — Гриша не вмешивается |
| `only-from` | Разрешено отвечать только владельцу |
| `agent-disabled` | Агент отключён в этом чате |
| `archived-silent` | Группа в режиме наблюдения/архива — ответы отключены |
| `policy-blocked` | Правила чата запрещают ответ |

## 5. Жизненный цикл чата

Состояния (`chats.status`): `pending`, `active`, `archived`, `disabled`.

```
Добавлен в группу → pending (требует настройки)
  ├─ выбран сценарий / правила → active
  ├─ удалён бот → archived
  ├─ владелец отключил → disabled
  └─ добавлен снова → active/архив реактивируется, правила сохраняются
Миграция migrate_to_chat_id → rekey всех таблиц (chats, chat_policy, user_rules, memory, moderation, handoffs) без потери правил
```

Правила:
- При удалении чат переводится в `archived`, данные не удаляются; при повторном добавлении архивный чат реактивируется без перезаписи правил (уже реализовано в `chat-setup`/V2).
- При миграции `migrate_to_chat_id` обновляются все ссылки; UI показывает уведомление «Группа перенесена, настройки сохранены».
- `pending` в UI: «Требует настройки» + CTA «Выбрать сценарий»; бот в этом состоянии не отвечает (кроме онбординга).
- Каждая смена статуса — событие `chat_events` и аудит.

## 6. Пресеты

`POST /api/mini/chats/:chatId/preset/preview` `{presetId}` → diff:
```json
{
  "preset": {"id":"secretary","title":"Секретарь в группе","description":"..."},
  "changes": [
    {"id":"chat.require_mention","from":false,"to":true},
    {"id":"chat.style","from":"neutral","to":"concise"}
  ],
  "replacesOverrides": true
}
```
`POST /api/mini/chats/:chatId/preset` `{presetId, revision}`:
1. Проверить права/ревизию.
2. Записать правила пресета (`presetRulesWithActor(presetId, actorId)`) в `user_rules` с источником `preset:<id>`, удалить/перезаписать прежние пресетные правила и пользовательские переопределения чата (с записью before в аудит).
3. Обновить `chats.preset_id`, `status=active`, `scenario`.
4. Вернуть effective + diff + audit.

UI: перед применением показать diff; если есть ручные изменения — предупредить «Ручные изменения в этом чате будут заменены правилами сценария». Кнопка «Вернуть правила сценария» перезаписывает только rules, не меняя память/аналитику.

## 7. Модерация

```
сообщение → ModerationService.check (правила links/flood/keyword)
  → candidate (без текста) → decision (status=queued, dryRun=true)
  → если mode=observe: только журнал/инбокс
  → если mode=ask: карточка владельцу → approve/reject
  → если mode=auto (только при подключённом executor): execute → moderation_audit
```

Ограничения:
- По умолчанию `dryRun=true`; live-действия невозможны без явного executor.
- Никогда не показывать текст сообщения в аналитике/аудите, если он не сохранён (он не хранится в `moderation_decisions`).
- `restrict`/`delete` требуют прав бота (`capabilities`); если прав нет — кнопка disabled с причиной.
- Отмена/апелляция: решение можно отклонить до исполнения; после исполнения — запись в аудит и статус; undo в Telegram возможен только если действие обратимо (например, снятие ограничения — отдельное действие, не автоматическое).
- Автоматический режим недоступен в UI, пока `moderationExecutorConfigured=false`; показывать «Требует подключения live-исполнителя» и не давать включить вводящим в заблуждение переключателем.

## 8. Память

```
message (group, mode != off) → extractMemoryCandidates(text, mode)
  → dedupe по (chat_id, dedupe_key) → insert/update item
  → status: decision=confirmed, question/follow_up=open, note=confirmed
  → recall (group_catchup) / поиск по FTS
```

Правила:
- `off` — ничего не пишется; существующие записи остаются (показываем это в подтверждении).
- `decisions_only` — только решения/вопросы/follow-up; `full` — плюс заметки.
- `memory_write` в правилах чата — дополнительный выключатель записи (если false — новые записи не создаются, даже если режим не off).
- Удаление/забывание: сейчас API меняет статус; для «Удалить навсегда» нужен отдельный метод с подтверждением и записью в аудит; в дизайне различать «Скрыть/В архив» и «Удалить».
- Приватность: не сохранять секреты/пароли/токены (нужен фильтр; в UI написать, что память не предназначена для секретов).

## 9. Approvals

```
tool call с риском >= threshold → create approval:
  {id, chatId, action, tool, args, actionHash, risk, expiresAt, status:"pending"}
  → уведомление в Telegram + Входящие
владелец нажимает Подтвердить/Отклонить:
  → сервер проверяет: status=pending, не истёк, actor=owner, actionHash совпадает с текущим запросом
  → approved/denied; исполнение только через verifyApprovalForAction перед side-effect
```

Истечение: по `expiresAt` → expired; повторное использование невозможно. Если аргументы изменились после подтверждения, hash не совпадёт → `ACTION_HASH_MISMATCH` → агент должен запросить новое подтверждение; UI показывает «Аргументы изменились — нужно новое подтверждение».

## 10. Learning loop

- Предложения уроков (`pending`) появляются во «Входящих» с объяснением, что изменится и для каких чатов.
- `approve/reject` вызывает существующий `/api/learning/proposals/:id/:action`; после решения — аудит и возврат обновлённого списка.
- Автоприменение по умолчанию выключено; включение —高风险, только с подтверждением и журналом; откат — отдельная кнопка «Откатить урок».
- В UI не показывать внутренние эмбеддинги/промпты; только понятное описание и область действия.

## 11. Handoff и аналитика

- Handoff: карточка со статусом, SLA, исполнителем; действия «Взять в работу», «Закрыть», «Переназначить» (если поддержано API). Просроченные выделяются.
- Аналитика: агрегаты по чату/периоду (сообщения, ответы, модерация, handoff); без хранения сырого текста в отчётах. При малом объёме данных — пустое состояние вместо нулей-обманок.

## 12. Виджеты и отчёты

- «Виджет» = сохранённая страница/дашборд в Mini App + ссылка/кнопка для чата.
- Генерация: шаблон + параметры (чат/период/метрика) → preview (HTML внутри Mini App) → сохранить.
- Публикация в чат: отправить rich/текстовое сообщение со ссылкой `t.me/<bot>/<app>?startapp=widget_<id>`; при открытии владельцем/разрешённым пользователем — страница виджета; чужим — отказ.
- Не использовать `sendWidget` (заблокирован Telegram в production). В «Диагностике» показывать статус: `widgets: unavailable (telegram restriction)`.
- Данные виджетов кешируются с TTL; при открытии — обновление.

## 13. API-контракты Mini App

Все ответы `{ ok: true, ... }` или `{ ok: false, error: "code", message?: "..." }`. Ошибки с HTTP 4xx/5xx; клиент переводит коды в тексты.

### 13.1. Auth
- `POST /api/mini/auth/telegram` `{initData}` → `{ok, token, me:{userId, role, isOwner, displayName, mode:"owner"}}` (или Set-Cookie + csrf)
- `GET /api/mini/me` → профиль/роль/owner
- `POST /api/mini/logout` → завершить сессию

### 13.2. Обзор и чаты
- `GET /api/mini/overview` → `{assistant:{online,provider,model,activeGroups}, attention:{approvals,moderation,learning,errors}, recentChanges:[...], recentChats:[...]}`
- `GET /api/mini/chats?query&status&cursor&limit` → `{items:[{chatId,title,chatType,status,visibilityMode,presetId,presetTitle,behaviorSummary,capabilitiesWarning}], nextCursor}`
- `GET /api/mini/chats/:chatId` → `{chat, preset, effectiveSettings, capabilities, diagnosticsSummary, memorySummary, moderationSummary}`
- `PATCH /api/mini/chats/:chatId/settings` `{revision, changes:[{id,value}]}` → `{ok, revision, changed, effective, requiresRestart, undoToken}`
- `POST /api/mini/undo` `{undoToken}` → `{ok, effective, revision}`
- `POST /api/mini/chats/:chatId/preset/preview` `{presetId}` → `{preset, changes, replacesOverrides}`
- `POST /api/mini/chats/:chatId/preset` `{presetId, revision}` → `{ok, revision, effective, changed}`
- `POST /api/mini/chats/:chatId/simulate` `{...}` → `{decision, reason, steps, explanation, usedSettings}`
- `GET /api/mini/chats/:chatId/rules` / `POST` / `PATCH /:ruleId` / `DELETE /:ruleId`
- `GET /api/mini/chats/:chatId/diagnostics` → `{capabilities, lastGate, migration, flags, checks}`

### 13.3. Ассистент
- `GET /api/mini/assistant` → `{revision, settings: PublicSettings, effectiveSettings:[...]}` (секреты только boolean)
- `PATCH /api/mini/assistant` `{revision, patch}` → `{ok, revision, changed, settings, requiresRestart, undoToken}`

### 13.4. Входящие
- `GET /api/mini/inbox?type=all|approvals|moderation|learning|handoff` → `{items:[...], counts}`
- `POST /api/mini/approvals/:id/decision` `{decision:"approve"|"deny", note?}` → `{ok, item}`
- `POST /api/mini/moderation/:id/decision` `{decision:"approve"|"reject", action?}` → `{ok, item}`
- `POST /api/mini/learning/:id/decision` `{decision:"approve"|"reject"}` → проксирует `/api/learning/proposals/:id/:action`
- `POST /api/mini/handoffs/:id` `{action:"assign"|"resolve"|"close", assignee?}`

### 13.5. Память, аналитика, виджеты, настройки
- `GET /api/mini/memory?chatId&kind&status&query` / `PATCH /api/mini/memory/:id` `{status}` / `DELETE /api/mini/memory/:id` (api-extend)
- `GET /api/mini/insights?chatId&period=24h|7d|30d` → `{metrics, breakdown, handoffs, moderation}`
- `GET /api/mini/widgets` / `POST /api/mini/widgets` / `POST /api/mini/widgets/:id/publish` `{chatId}` / `DELETE`
- `GET /api/mini/integrations` / `PATCH /api/mini/integrations/:id` `{enabled}` (проверка capability)
- `GET /api/mini/audit?limit&cursor` → `{entries:[{at, actor, scope, targetId, action, before, after, source}]}`
- `GET /api/mini/diagnostics` → `{ok, checks:[{id,label,ok,detail}], files:{...}, telegram:{...}, miniApp:{...}}`
- `POST /api/mini/maintenance/restart` (если разрешено supervisor; иначе 501 и UI скрывает)

### 13.6. Ревизии и конкурентность
- Все мутирующие запросы принимают `revision`/`If-Match`; сервер возвращает новую ревизию.
- 409 `revision_conflict` содержит `currentRevision` и, по возможности, актуальные эффективные настройки; клиент предлагает «Обновить».
- Идемпотентность: `Idempotency-Key` для undo/approve; повторный approve уже решённого возвращает 409 `already_decided`.

## 14. Модель данных (сущности для Mini App)

```
Chat { chatId, title, type, status, visibilityMode, presetId, scenario, workspaceId, capabilities, updatedAt, lastSeenAt }
SettingDefinition { id, label, description, scope, type, defaultValue, options?, risk, implemented }
SettingOverride { chatId, settingId, value, actor, createdAt, updatedAt }   // поверх user_rules/policy
Preset { id, title, description, rules[] }
Rule { id, chatId?, scope, text, key?, value?, kind, enabled, source, priority }
MemoryItem { id, chatId, kind, text, status, owner?, dueAt?, confidence, createdAt, updatedAt }
ModerationRule { id, chatId, kind, pattern?, threshold?, windowSeconds?, action, enabled }
ModerationDecision { id, chatId, userId, reason, action, status, dryRun, createdAt, decidedBy? }
Approval { id, chatId, tool, argsSummary, actionHash, risk, status, expiresAt, createdAt }
Handoff { id, chatId, status, assignee?, slaDueAt, createdAt }
LearningProposal { id, title, status, scope, createdAt }
Widget { id, title, template, params, createdAt }
AuditEvent { at, actor, scope, targetId, action, before, after, source }
DiagnosticsCheck { id, label, ok, detail? }
```

Хранение: не дублировать эффективные значения; хранить только переопределения и базовые сущности, эффективные значения вычисляются. Кэш read model (in-memory/TTL 5–15 сек) инвалидируется по событию записи; при открытии Mini App — принудительное обновление (stale-while-revalidate).

## 15. Edge cases и поведение при сбоях

- **Невалидный/просроченный initData**: 401 → экран «Сессия устарела. Закройте и откройте Пульт заново из Telegram».
- **Не владелец**: 403 → экран отказа; никаких данных.
- **Прямой URL**: показать инструкцию открыть из Telegram; не раскрывать структуру.
- **Конфликт ревизий**: баннер, «Обновить», не затирать введённое.
- **Ошибка сети при сохранении**: откат переключателя, toast «Не удалось сохранить», кнопка «Повторить» (повторяет последнюю мутацию с новым revision).
- **Таймаут Telegram API**: диагностика показывает, что бот не смог применить действие; UI не сообщает «готово», пока сервер не подтвердил.
- **Группа удалена**: archived + пометка; настройки читаемы, действия по отправке отключены.
- **Миграция chat_id**: все ссылки переписаны; старый URL редиректит на новый chatId.
- **Одновременные действия в Telegram и Mini App**: после возврата фокуса/обновления — перечитать состояние; при расхождении — предупреждение и обновление.
- **Пустой ownerUserId в конфиге**: ACL должны быть closed по умолчанию; нельзя открывать Mini App всем.
- **Секреты**: API никогда не возвращает ключи; только `configured: true/false`; поля ввода ключа — write-only, после сохранения очищаются.
- **Опасное изменение**: подтверждение с перечислением последствий; двойное подтверждение для смены владельца/ACL/включения auto-модерации.

## 16. Критерии приёмки (дизайн → реализация)

1. Владелец открывает Mini App только из Telegram; при прямом открытии/чужом аккаунте данные не видны.
2. На главной видно состояние Гриши, группы, требующие внимания, и последние изменения.
3. Карточка группы показывает итоговое поведение и источник каждого переключателя; переключение сохраняется, даёт undo и пишется в аудит.
4. Симулятор корректно объясняет «ответит/не ответит/архив» для набора тестовых сообщений и совпадает с `evaluatePolicy`.
5. Смена пресета показывает diff и заменяет правила; ручные изменения можно сбросить к сценарию.
6. Опасные действия требуют подтверждения; отключение модерации/приватности/смена владельца логируются.
7. Во «Входящих» можно принять/отклонить approval, moderation, learning; статусы меняются и отражаются в UI.
8. Память можно переключать по режимам, подтверждать/убирать записи; действия отражены в API.
9. Ошибки сети/конфликты/просроченная сессия имеют понятные состояния без потери данных.
10. На экранах 360px и 430px нет горизонтального скролла, тач-цели ≥44px, тёмная/светлая темы читаемы.

## 17. Этапность реализации

| Этап | Что делаем | Результат |
|---|---|---|
| 0. Каркас | Mini App хост/маршрут, initData auth, owner-gate, оболочка + навигация | Вход только владельцем |
| 1. Чтение | /overview, /chats, /chats/:id (effective), /assistant, /diagnostics | Владелец видит состояние и настройки |
| 2. Запись | PATCH settings + revision + audit + undo, preset preview/apply | Переключатели и сценарии работают |
| 3. Симулятор | /simulate + объяснения | Понятно, почему Гриша отвечает |
| 4. Входящие | approvals, moderation, learning, handoff | Решения принимаются из Mini App |
| 5. Память/аналитика | режимы памяти, список/статусы, insights | Полный контроль памяти и метрик |
| 6. Виджеты/интеграции | страницы/виджеты, публикация ссылкой, интеграции | Отчёты и внешние сервисы |
| 7. Роли | приглашения, admin/manager, ограничения | Будущее расширение |

## 18. Риски и меры

| Риск | Мера |
|---|---|
| Расхождение эффективных значений UI и бота | Один серверный резолвер; UI только отображает; тесты паритета с `evaluatePolicy` |
| Потеря данных при миграции/смене пресета | Preview/diff, аудит before/after, архив старых правил, undo |
| Случайное отключение модерации/приватности | Явное подтверждение, предупреждения, отдельный цвет, аудит |
| Утечка данных при неверной проверке initData | HMAC + auth_date + constant-time, тесты, owner-only, отсутствие данных в 401/403 |
| Конфликты одновременных изменений | revision/ETag, 409, явное обновление |
| Live-модерация без прав | Проверять capabilities; не показывать активные кнопки без прав |
| Telegram ограничивает виджеты | Не использовать sendWidget; ссылки/rich/страницы Mini App |
