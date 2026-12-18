# 03. Approvals UX и permission modes

## Цель
Сделать опасные действия агента предсказуемыми: агент предлагает действие, пользователь подтверждает в PWA/Telegram, решение привязано к конкретному действию/аргументам и попадает в аудит. Permission modes - как в T3 Code, но адаптированные под секретаря.

## Текущее состояние
- `apps/agent/.pi/extensions/approval-gate/ApprovalService.ts` - `approvals.sqlite`, action_hash, authorized approvers, consume.
- `apps/api/src/control.ts` и `mini-app/provider.ts` - чтение/решения approvals.
- `apps/api/src/app/turns/worker.ts` - пока нет approval-gate для инструментов.

## Подпункты и решения

### 3.1. Permission modes
Добавить в настройки пользователя/чата `permissionMode`:
- `default` - безопасные инструменты выполняются, опасные требуют approve.
- `auto_safe` - автоматически выполнять read-only/локальные действия; внешние (отправка, деньги, удаление) - approve.
- `strict` - каждое действие с побочным эффектом требует approve.
- `readonly` - только чтение, write-tools отключены.
- Режим хранится в `secretary.sqlite` (`user_settings`) и передаётся в worker; UI PWA/Telegram показывает текущий режим.

### 3.2. Модель approval для PWA/worker
Добавить в `packages/secretary-data` таблицу `app_approvals` (или переиспользовать `approvals.sqlite` через общий сервис):
- `id`, `tenant_id`, `user_id`, `conversation_id`, `turn_id`, `tool_call_id`, `tool_name`, `action_hash`, `args_redacted`, `risk`, `status` (`pending/approved/rejected/expired/consumed`), `reason`, `expires_at`, `created_at`, `decided_at`.
- Связь с turn: события `approval.required` / `approval.resolved`.

### 3.3. Action hash и привязка к аргументам
- `action_hash = sha256(tool_name + canonical_json(args) + tool_call_id + turn_id)`.
- Approve принимается только если hash совпадает; повторное использование после consume невозможно.
- При изменении аргументов approval недействителен.
- Для «разрешить на сессию» - отдельная запись `approval_grant` с областью `(user, tool, risk, conversation?)`, TTL, отзываемая; action hash всё равно проверяется.

### 3.4. Worker flow
1. Перед выполнением tool worker вызывает `policy.check(tool, args, mode, grants)`.
2. Если нужен approval: создать запись, эмитировать `approval.required`, turn перевести в `waiting_approval` (lease продлевается/освобождается).
3. PWA/Telegram получают уведомление/карточку.
4. При approve: turn возвращается в очередь/продолжает с того же шага; worker проверяет hash и consume.
5. Reject/expire: `tool.finished` с error/`approval.rejected`, агент получает tool-result «отклонено пользователем».
6. Доступно только владельцу/`chat_admin`; scope проверяется в `@griha/secretary-core`.

### 3.5. API
- `GET /api/app/approvals?status=pending` - список для PWA.
- `POST /api/app/approvals/:id/decide` `{decision:"approve"|"reject", reason?, scope?: "once"|"session"}`.
- SSE-события `approval.required`, `approval.resolved` в `/chat/turns/:id/stream`.
- Telegram: inline-кнопки Approve/Reject (уже есть инфраструктура approvals).

### 3.6. UI PWA
- Экран/панель «Подтверждения» с бейджем pending.
- Карточка: инструмент, краткое описание, риск, аргументы (redacted), срок, кнопки «Разрешить», «Отклонить», «Разрешить на сессию».
- После решения карточка исчезает/показывает статус; событие приходит в timeline.

### 3.7. Аудит и безопасность
- В аудит: кто, что, когда, решение, hash, risk; без секретов.
- Approval нельзя одобрить чужим пользователем/чатом; membership/ownership проверка.
- Expiry: pending старше N минут -> expired; worker обрабатывает как reject.
- Rate limit на approve/reject.

## Файлы
- `packages/secretary-core/src/approvals.ts` - типы, risk, policy.
- `packages/secretary-data/src/store.ts` - `app_approvals`, grants.
- `apps/api/src/app/approvals/service.ts` + `routes/app/approvals.ts`.
- `apps/api/src/app/turns/worker.ts` - пауза/продолжение turn.
- `apps/secretary/src/app.ts` - экран approvals.
- `apps/agent/.pi/extensions/approval-gate/ApprovalService.ts` - общий формат/интеграция.

## Оптимизация
- Не хранить большие args: только summary + hash + ссылку на событие.
- Индекс `(tenant_id, status, created_at)`; pending выборка дешевле.
- PWA обновляет approvals по SSE/короткому poll, не полным reload.

## Тестирование
- Unit: action_hash стабилен; tampered args -> mismatch; approve only once; expired.
- Integration: tool с risk=high -> `waiting_approval` -> reject -> ответ агента; approve -> tool выполнен.
- Permission modes: `readonly` блокирует write; `strict` спрашивает даже medium; `auto_safe` пропускает read.
- Session grant: approve once -> повторный вызов проходит; revoke -> снова спрашивает.
- Security: другой пользователь/tenant не может одобрить; аудит записан.
- E2E PWA/Telegram: карточка, approve/reject, таймлайн.

## Критерии приёмки
- Ни один опасный инструмент не выполняется без разрешения в strict/default.
- Approve привязан к hash и не переиспользуется после consume.
- Решение видно в PWA, Telegram и аудите.
