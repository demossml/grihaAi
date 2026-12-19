# F-08. Групповые виджеты по умолчанию fail-open по launch-token

**Severity:** Medium (High для виджетов с PII/табелем)  
**Статус:** open  
**Компоненты:** `packages/widgets/src/access.ts`, `apps/api/src/routes/widgets.ts`, `packages/widgets/src/schema.ts`, `apps/api/src/routes/app/widgets.ts`, `apps/agent/.pi/extensions/telegram-mini-widgets`.

## 1. Проблема
`evaluateWidgetAccess` считает пользователя участником чата, если:
```ts
const tokenMember =
  widget.access.mode === "chat" && input.launchTokenValid === true && membership === null;
```
`makeDefaultMembershipChecker` возвращает `null`, если `GRIHA_WIDGET_VERIFY_MEMBERSHIP !== "1"` (а также при ошибке сети). По умолчанию env не включён, значит:
- любой Telegram-пользователь, получивший/переславший ссылку с launch-token, получает доступ к `chat`-виджету (например, табелю с ФИО/часами) без проверки членства в чате;
- если checker недоступен из-за VPN/прокси, доступ тоже открывается.

Для группы это может быть приемлемо для публичных виджетов, но для персональных данных противоречит fail-closed требованиям.

## 2. Причина
Fallback «token possession = member» выбран, чтобы виджеты работали без сетевого доступа API к Telegram. При этом политика не различает публичные и чувствительные виджеты; default небезопасен для PII.

## 3. План исправления

### Шаг 1. Явная политика доступа
В схеме виджета `access` добавить:
```ts
{
  mode: "chat";
  chatId: string;
  membership: "strict" | "token"; // default: "strict" для chat
  requireToken?: boolean;
}
```
- `membership: "strict"` (default для `mode:"chat"`) - требуется `getChatMember` = member + launch-token.
- `membership: "token"` - разрешён только launch-token (для публичных/нечувствительных страниц), явно выбирается создателем/шаблоном.
- Для вида `timesheet`/PII - `strict` по умолчанию; UI/агент не может случайно выбрать `token`.

### Шаг 2. Изменить `evaluateWidgetAccess`
- `tokenMember` разрешать только если `access.membership === "token"` (или явный `allowTokenOnly`).
- При `membership === null` и `strict` -> `{allow:false, reason:"membership_unverified"}` (fail-closed), кроме owner.
- Логировать причину отказа (без PII) для аудита.

### Шаг 3. `makeDefaultMembershipChecker`
- Убрать неявный `return null` при `GRIHA_WIDGET_VERIFY_MEMBERSHIP !== "1"` для strict-виджетов: либо всегда проверять (при наличии bot token), либо возвращать `{unverified:true}` и access решает по политике.
- `GRIHA_WIDGET_VERIFY_MEMBERSHIP=0` не должен делать strict fail-open; он может только разрешить `token`-режим.
- Учитывать прокси/таймаут; кэш 5 минут с явным `unknown`.
- При ошибке сети для strict -> deny (email/лог), для token - allow.

### Шаг 4. Совместимость с существующими виджетами
- Для уже созданных `chat`-виджетов без `membership`: при миграции/чтении трактовать как `strict`, чтобы не открыть PII; если нужно сохранить old behavior - миграция/флаг `GRIHA_WIDGET_LEGACY_TOKEN_ACCESS=1` с явным решением.
- При создании через агентский tool `mini_widget_create` / API: автоподстановка `membership:"strict"` для `access.mode:"chat"`, если не указано; для шаблонов `finance/timesheet` - strict.
- API owner send: token всё равно выдаётся (`issueAccessToken`), но access требует membership.
- PWA/Telegram сообщение: пояснить «доступно участникам чата».

### Шаг 5. UX/сообщения
- При `membership_unverified` клиент показывает «Не удалось подтвердить участие в чате. Откройте виджет из группы ещё раз».
- В Пульте/настройках виджета показывать выбранную политику доступа.

## 4. Тестирование
- Unit `evaluateWidgetAccess`:
  - chat+strict, token valid, membership null -> deny;
  - chat+strict, membership member -> allow;
  - chat+strict, membership false -> deny;
  - chat+token, token valid, membership null -> allow;
  - owner всегда allow (active).
- Integration:
  - group widget (strict) с `membershipChecker` -> outsider 403, member 200;
  - checker throws/network error -> strict 403, token-mode 200;
  - forwarded token outsider -> 403.
- Миграция: старый chat-виджет без membership -> strict; проверить, что участник открывает, чужак - нет.
- Регрессия: owner preview, timesheet calendar/table, action permissions.

## 5. Усовершенствование
- Явные роли доступа: `chat`, `chat_admins`, `users`, `public` (для последнего - без token).
- Кэширование membership с отрицательным TTL (короткий) и invalidation при смене прав.
- Отдельный `shareToken` с ограничением по времени/использованию; не использовать один токен на все чаты.
- Метрики: widget access deny/allow по reason; алерт на всплеск membership_unverified.
- Документация: матрица «тип данных × режим доступа».

## 6. Критерии приёмки
- [ ] Групповой виджет с PII по умолчанию fail-closed без подтверждённого членства.
- [ ] Публичные/нечувствительные виджеты могут явно использовать token-режим.
- [ ] Старые виджеты не открывают данные чужим после миграции.
- [ ] Тесты на member/outsider/network error/forwarded link.
