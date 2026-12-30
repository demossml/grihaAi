# 04 — W2: Автоматизации 2.0 (G5-07…G5-12)

Общий запрет: не менять существующие поля `CreateSchema` в `routes/app/automations.ts` (`name, description, conversationId, triggerType, trigger, recipe, timezone, mode, maxBudgetUsd, maxIterations`), не менять коды `skipped` (`automation_disabled`, `automation_budget_exhausted`, `exclusive_run_active`, `automation_prompt_missing`), не менять `claimOneOffAutomation`/`processDueAutomations` семантику кроме явно указанного.

---

## G5-07 — Delivery: `deliver_to` + `notify always|on_condition` (5 SP)

**Разрешено менять:** `apps/api/src/routes/app/automations.ts`, `apps/api/src/app/automations/service.ts`, `packages/secretary-data/src/store.ts`, `apps/secretary/src/screens/*` (формы автоматизаций, если есть; иначе экран, где создаются автоматизации), `apps/secretary/src/events/*`.
**Создать:** `apps/api/src/automation-delivery.test.ts`.

**Контракт:**
1. `recipe.delivery` (D6): `{to?: Array<{type:"conversation", id:string}>, notify?: "always"|"on_condition", condition?: string}`.
   Валидация в `CreateSchema`: `delivery: z.object({to: z.array(z.object({type:z.literal("conversation"), id:z.string().min(1).max(120)})).max(10).optional(), notify: z.enum(["always","on_condition"]).default("always"), condition: z.string().max(1000).optional()}).optional()`.
   Если `notify === "on_condition"` и `condition` пуст → 400 `validation_error`.
2. `createAutomation`: кладёт `delivery` в `recipe_json` (не трогая остальные ключи).
3. `triggerAutomationInner`:
   - После создания turn/run: если `notify === "on_condition"` — run создаётся как обычно, но поле `notified` (см. п.4) = 0; после завершения хода (там, где turn становится `completed`) вычисляется условие: **детерминированно** — если сообщение ассистента отсутствует/пустое → quiet; иначе если в нём есть маркер `[[NO_NOTIFY]]` (первая строка) → quiet; иначе notify. (Никаких LLM-вызовов; условие-текст передаётся в промпт как инструкция с требованием вернуть `[[NO_NOTIFY]]`, если сообщать нечего.) Это решение фиксируется здесь как часть контракта.
   - При `notify === "always"` поведение как сейчас.
   - `delivery.to`: если задан — доставка (создание message) идёт в указанные conversations; **проверка доступа**: `store.getConversation(id)` существует и `tenantId` совпадает и пользователь — участник/владелец; иначе `skipped: "automation_delivery_forbidden"` (новый skipped-код; существующие не менять).
   - Default: если `delivery.to` не задан — исходная conversation автоматизации (как сейчас).
4. В `automation_runs` добавить (D6 — можно без колонок, но проще колонками; **решение: добавить колонки** `quiet INTEGER NOT NULL DEFAULT 0`, `notified INTEGER NOT NULL DEFAULT 0`, `delivered_to TEXT`): `ensureColumn` идемпотентно; старые run'ы получают `quiet=0, notified=0`.
5. `GET /automations/:id/runs` возвращает дополнительно `quiet: boolean`, `notified: boolean`, `deliveredTo: string[]`.
6. UI: в форме создания/редактирования — блок «Доставка»: select «Здесь» / «В другой чат» (список чатов пользователя), toggle «Уведомлять всегда» / «Только если есть что сообщить» + textarea условия (required при on_condition). Кнопки/поля не ломают существующую форму.
7. Audit: `automation.run.quiet` при quiet-прогоне (в дополнение к существующему audit создания/триггера — не заменять).

**Тесты `apps/api/src/automation-delivery.test.ts`:**
- `it("defaults delivery to the source conversation")`
- `it("delivers to explicit target conversation")` — созданы 2 чата, сообщение появилось в целевом.
- `it("rejects delivery to another tenant's conversation")` → `skipped: "automation_delivery_forbidden"`, сообщений нет.
- `it("marks run quiet when notify=on_condition and reply has NO_NOTIFY marker")` → `quiet=true`, `notified=false`, нет сообщения в чате, audit `automation.run.quiet`.
- `it("notifies when reply has no marker")`
- `it("requires condition when notify=on_condition")` → 400.
- `it("keeps existing behavior when delivery is absent")` — регресс-тест на текущий сценарий.

**Запрещено:** LLM-оценка в коде; менять существующие skipped-коды; менять `processDueAutomations` cron-логику.

**Приёмка:** новые тесты + существующие `automations-claim.test.ts`, `w4-features.test.ts` зелёные.

---

## G5-08 — Изолированный контекст запуска + `attach_history` (3 SP)

**Разрешено менять:** `apps/api/src/app/automations/service.ts`, `packages/secretary-data/src/store.ts` (если нужен helper создания conversation), `apps/api/src/routes/app/automations.ts` (schema recipe). **Создать:** `apps/api/src/automation-isolation.test.ts`.

**Контракт (D16):**
1. `recipe.context?: "isolated" | "conversation"` (default `"isolated"`).
2. `triggerAutomationInner`:
   - `isolated` (default): для каждого run создаётся **новый** conversation: `store.createConversation({tenantId, userId, channel:"pwa", title:`Automation run: ${automation.name}`})`; turn создаётся в нём; в `automation_runs` сохраняется `turn_id`; `conversation_id` самой автоматизации **не меняется** (важно: иначе поломается повтор).
   - `conversation` (legacy): текущее поведение — turn в `automation.conversation_id` (или создаётся один, если пуст).
   - `recipe.attach_history?: boolean` (default false): допустим только при `context="conversation"`; если true и контекст isolated → 400 `validation_error`.
3. В промпт фонового turn'а (первое системное сообщение/часть prompt) добавляться строка: `Фоновый запуск автоматизации: истории чата нет, опирайся на инструкцию и память.` — добавлять только в isolated-режиме, чтобы не менять существующий текст в legacy.
4. Документация: `docs/` файл с описанием (найти раздел automation в docs; если нет — `docs/AUTOMATIONS-CONTEXT.md`), 15 строк.

**Тесты `apps/api/src/automation-isolation.test.ts`:**
- `it("runs isolated automation in a fresh conversation")` — история исходного чата не видна; новый conversation created; automation.conversation_id не изменился.
- `it("legacy conversation mode keeps the original conversation")` — `recipe.context="conversation"` — turn в исходном чате.
- `it("attach_history is rejected in isolated mode")` → 400.

**Запрещено:** менять поведение без `recipe.context` для существующих автоматизаций? — **Нет: default меняется на isolated (D16)**, это единственное разрешённое изменение поведения. Явно указать в отчёте.

**Приёмка:** тесты зелёные; `automations-claim.test.ts` обновлять не нужно, если он не проверяет conversationId (проверить и, если проверяет — BLOCKED).

---

## G5-09 — Deep-links автоматизаций (3 SP)

**Разрешено менять:** `apps/secretary/src/app.ts` (роутер/хэш), `apps/secretary/src/screens/*` (форма автоматизаций), `apps/secretary/src/events/*`, `apps/secretary/src/lib/*`. **Создать:** `apps/secretary/src/screens/automation-deeplink.test.ts`.

**Контракт:**
1. Формат хэша: `#automation/new?name=<>&cron=<>&prompt=<>&tz=<>&notify=always|on_condition`.
2. Функция `parseAutomationDeepLink(hash: string): {name?, cron?, prompt?, tz?, notify?} | null` в `screens/` или `lib/` — URL-декодирование, обрезка длины (name≤200, prompt≤20000, tz≤80), игнор неизвестных/битых параметров, `null` если нет `automation/new`.
3. При открытии хэша форма заполняется; **создание не происходит** без нажатия «Сохранить».
4. Кнопка «Поделиться шаблоном» на карточке автоматизации: собирает URL из `location.origin + location.pathname + "#automation/new?...";` копирует в буфер; toast «Ссылка-шаблон скопирована».
5. Никаких новых роутов на сервере.

**Тесты `apps/secretary/src/screens/automation-deeplink.test.ts`:**
- `it("parses valid deep link")`
- `it("returns null for unrelated hashes")`
- `it("ignores unknown params and clamps long values")`
- `it("prefills form fields without creating automation")` (рендер формы с переданными значениями).

**Запрещено:** менять серверные роуты, добавлять новые UI-страницы.

---

## G5-10 — CLI local trigger + stdin (3 SP)

**Разрешено менять:** `package.json` (scripts), существующий CLI (найти: `apps/obs-cli` или `scripts/`), `apps/api/src/routes/app/automations.ts` (только если нужен API-хелпер для webhook). **Создать:** `scripts/trigger.test.mjs` (по конвенции `npm run test:scripts`).

**Контракт:**
1. `npm run trigger -- <automationId> ["prompt"]` → `scripts/trigger.ts` (или `.mjs`, по конвенции scripts).
2. Аргументы: automationId (обязателен); prompt — второй аргумент, либо stdin (если не TTY и нет аргумента); пустой prompt → ошибка exit 2.
3. Отправка: `POST ${GRIHA_API_URL ?? "http://127.0.0.1:8787"}/automations/webhook/${id}` с телом `{prompt}` и заголовком `x-webhook-key: ${GRIHA_WEBHOOK_KEY}` (или тем заголовком, который реально ожидает `verifyAutomationWebhook` — **проверить код и использовать его**; при расхождении BLOCKED).
4. `GRIHA_API_URL` и `GRIHA_WEBHOOK_KEY` обязательны; без них — exit 2 с подсказкой.
5. Вывод: `runId` и `turnId` (JSON или строка); при HTTP-ошибке — stderr + exit 1.
6. Скрипт не печатает ключ.

**Тесты `scripts/trigger.test.mjs`:** unit-парсинг аргументов (функция export), stdin-чтение (mock), ошибка без env, ошибка пустого prompt. Без реального HTTP (или с локальным node:http сервером-заглушкой).

**Запрещено:** новый endpoint, обход webhook-ключа, хранение секрета в файле.

---

## G5-11 — Управление автоматизациями из чата (5 SP)

**Разрешено менять:** `packages/tool-catalog/src/*`, `apps/api/src/app/turns/*` (регистрация/выполнение инструментов), `apps/api/src/routes/app/automations.ts` (если не хватает внутренних вызовов). **Создать:** `apps/api/src/automation-chat-control.test.ts`.

**Контракт:**
1. Найти существующий механизм инструментов (tool-catalog + worker). Добавить инструмент(ы) по той же схеме (не менять существующие):
   - `automation_list` — args `{}` → список автоматизаций пользователя (id, name, triggerType, nextRunAt, enabled).
   - `automation_update` — args `{id, cron?: string, timezone?: string, name?: string, prompt?: string}` → обновляет; при `cron` пересчитывает `next_run_at` через `nextCronTime`; audit `automation.updated`.
   - `automation_set_enabled` — args `{id, enabled: boolean}` → pause/resume; audit.
   - `automation_runs` — args `{id, limit?: number}` → последние run'ы (limit ≤ 20), с quiet/notified.
2. Права: инструменты доступны только при `hasCapability(..., "automation.manage")` (как `requireManage` в роуте); чужой tenant → результат-ошибка `automation_not_found` (не 500).
3. Обновление через инструмент не обходит существующие проверки валидации: переиспользовать те же функции/валидацию, что роут `PATCH` (если PATCH нет — только созданные в этой задаче; не изобретать новый HTTP-роут). Если в роуте нет PATCH-обновления — добавить внутреннюю функцию в `app/automations/service.ts` `updateAutomation(store, ...)`, использовать её и в инструменте, и (опционально) в существующем роуте — без изменения ответов.
4. Отдельно: роут `PATCH /automations/:id` (если отсутствует) добавлять **не требуется** — только если нужно для UI; не входит в задачу.
5. Пересчёт `next_run_at` при изменении `cron` выполнять в той же транзакции.

**Тесты `apps/api/src/automation-chat-control.test.ts`:**
- `it("lists automations via tool")`
- `it("updates cron and recomputes next run")`
- `it("pauses and resumes automation")`
- `it("hides another tenant's automation")`
- `it("requires automation.manage capability")` → ошибка/403 по конвенции инструментов.

**Запрещено:** менять существующие инструменты, вводить естественно-языковой роутер (это делает существующий loop), менять системный промпт кроме добавления описания инструмента (если описания генерируются из tool-catalog — ничего не менять).

---

## G5-12 — Takeover: ручное вмешательство отменяет доставку (3 SP)

**Разрешено менять:** `apps/api/src/routes/app/automations.ts`, `apps/api/src/app/automations/service.ts`, `packages/secretary-data/src/store.ts`, `apps/secretary/src/events/*` (кнопка отмены). **Создать:** `apps/api/src/automation-takeover.test.ts`.

**Контракт:**
1. Статусы run: существующие + `cancelled` (уже используется? проверить; если нет — добавить в допустимые).
2. `POST /automations/runs/:runId/cancel` (проверка tenant/user) → если run в `delivering`/`delivered` → 409 `automation_run_conflict`; иначе `status="cancelled"`, audit `automation.run.cancelled`, ответ `{ok:true, run}`. Идемпотентно: повторный cancel на cancelled → 200 (не 409).
3. Доставка результата (где бы она ни выполнялась — найти в коде: сообщение создаётся в `triggerAutomationInner` как prompt, а ответ — в worker) — перед публикацией финального ответа в целевой чат проверить `run.status !== "cancelled"`; если cancelled — не публиковать.
4. UI: в списке run'ов кнопка «Отменить уведомление» для `queued/running` (data-action `automation-run-cancel`), запрос к новому роуту, toast/обновление.

**Тесты `apps/api/src/automation-takeover.test.ts`:**
- `it("cancels a queued run and suppresses delivery")`
- `it("returns 409 when run already delivered")`
- `it("is idempotent for cancelled run")`
- `it("is tenant-scoped")`

**Запрещено:** удалять run, менять существующие статусы, трогать `refreshAutomationRuns` mapping (кроме добавления cancelled → cancelled).

**Приёмка W2:** все тесты зелёные; `npm run test -w @griha/api` зелёный; `npm run typecheck` зелёный; отчёт `waves/W2-REPORT.md`.
