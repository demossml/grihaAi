# Контекст запуска автоматизаций

- По умолчанию (`recipe.context` не задан или `"isolated"`) каждый запуск автоматизации создаёт отдельный новый чат `Automation run: <name>`.
- В изолированном режиме модель не видит историю исходного чата; в prompt добавляется строка «Фоновый запуск автоматизации: истории чата нет, опирайся на инструкцию и память.».
- `automation.conversation_id` в изолированном режиме не меняется: это идентификатор чата автоматизации/доставки, а не контекст выполнения.
- Legacy-режим включается явно: `recipe.context = "conversation"` — turn выполняется в исходном чате автоматизации (или в нём же создаётся один раз, как раньше).
- `recipe.attach_history` допустим только при `context = "conversation"`; в изолированном режиме API отвечает `400 validation_error`.
- Доставка результата управляется `recipe.delivery`: `to` (список чатов-получателей), `notify: "always" | "on_condition"`, `condition` (обязателен для `on_condition`).
- При `on_condition` пустой ответ или первая строка с маркером `[[NO_NOTIFY]]` помечают run как `quiet`, сообщение в целевой чат не доставляется, пишется audit `automation.run.quiet`.
- Без `delivery.to` результат доставляется в чат автоматизации (исходный conversation, как раньше).
- Перед доставкой в чужой/недоступный чат проверяется tenant и доступ пользователя; иначе trigger возвращает `automation_delivery_forbidden`.
- Ручная отмена run (`POST /automations/runs/:runId/cancel`) отменяет доставку: финализатор не публикует результат для `cancelled` run.
- Ручное вмешательство (cancel) идемпотентно: повторный cancel возвращает 200, а попытка отменить `delivering`/`delivered` — 409 `automation_run_conflict`.
- Поля run: `quiet` (boolean), `notified` (boolean), `deliveredTo` (string[]) возвращаются в `GET /automations/:id/runs`.
- Управление из чата: инструменты `automation_list`, `automation_update`, `automation_set_enabled`, `automation_runs` требуют capability `automation.manage`.
- Обновление cron пересчитывает `next_run_at` в той же транзакции; время считается в timezone автоматизации.
- Все изменения пишут audit: `automation.updated`, `automation.run.cancelled`, `automation.run.quiet`, `automation.triggered`.
- Документ описывает контракт G5-07/G5-08/G5-11/G5-12 (PLAN-GRIHA-V5-AUDITED).
