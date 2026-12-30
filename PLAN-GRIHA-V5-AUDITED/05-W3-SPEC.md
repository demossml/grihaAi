# 05 — W3: Права и безопасность (G5-13…G5-18)

---

## G5-13 — Permission modes на сессию (6 SP)

**Разрешено менять:** `apps/api/src/routes/app/chat.ts` (settings), `apps/api/src/routes/app/rooms.ts` (settings), `packages/secretary-data/src/store.ts`, `apps/api/src/app/policy.ts` или где живёт проверка инструментов (найти `approval`/tool policy), `apps/api/src/routes/app/permissions.ts` (guardian), `apps/secretary/src/screens/thread.ts`, `apps/secretary/src/events/*`.
**Создать:** `apps/api/src/permission-modes.test.ts`.

**Контракт:**
1. Значение: `permission_mode ∈ "read-only" | "ask" | "auto-review" | "full"`, default `"ask"`.
2. Хранение: `conversations.settings_json` (или где уже хранятся настройки чата — найти `conversation settings` в коде; если отдельная колонка `settings_json` — добавить туда ключ `permissionMode`; не создавать новую таблицу).
3. API: `GET /chat/:id/settings` возвращает `permissionMode` (default "ask"); `PATCH /chat/:id/settings` принимает `permissionMode` (zod enum). Для комнат: `PATCH /rooms/:id` или `GET/PATCH /rooms/:id` (найти существующий settings-эндпоинт; если его нет — не добавлять новый, а использовать `PATCH /chat/:id/settings` для conversation комнаты; **проверить и использовать существующее**).
4. Логика enforcement в точке выполнения инструмента (найти, где проверяется approval при tool call):
   - `read-only`: любые mutating-инструменты (write/edit/exec/shell/delete) → отказ `permission_denied` без создания approval; read-инструменты работают.
   - `ask`: текущее поведение (approval как сейчас).
   - `auto-review`: mutating-инструмент сначала прогоняется через `reviewApprovalWithGuardian` (как в `routes/app/permissions.ts`); `allow` → выполняет; `deny` → отказ; `ask` → обычный approval.
   - `full`: разрешено только если у пользователя роль `admin`/`owner` (взять существующую проверку роли, не вводить новую); в комнате (`conversation.kind === "group"` или `room_key` задан) — 403 `permission_denied` при попытке установить.
5. Смена режима: audit `chat.permission_mode.changed` с `{targetId, meta:{from,to}}`.
6. Capability `permission.full` не требуется — достаточно роли admin/owner (не вводить новую capability, чтобы не путать). **Примечание:** D18 упоминает `permission.full`; решение уточнено: используется существующая роль, capability не вводим (это фиксируется здесь как правка D18).
7. UI: селектор в шапке чата: «Только чтение», «Спрашивать», «Авто-проверка», «Полный доступ» (последний скрыт для не-admin).

**Тесты `apps/api/src/permission-modes.test.ts`:**
- `it("defaults to ask mode")`
- `it("blocks mutating tools in read-only mode without creating approval")`
- `it("uses guardian in auto-review mode")` — мок guardian allow/deny/ask.
- `it("rejects full mode in a group room")` → 403.
- `it("rejects full mode for non-admin")` → 403.
- `it("writes audit on mode change")`
- `it("keeps existing approval flow in ask mode")` — регресс.

**Запрещено:** менять существующий guardian-сервис, менять поведение `ask`, вводить новые роли.

---

## G5-14 — Авторитет апрувов (4 SP)

**Разрешено менять:** `apps/api/src/routes/app/approvals.ts`, `packages/secretary-data/src/store.ts`, `packages/secretary-core/src/index.ts` (capability). **Создать:** `apps/api/src/approval-authority.test.ts`.

**Контракт:**
1. Роут разрешения approval (найти: `POST /approvals/:id/resolve` или аналог): 
   - Если `approval.requested_by === "agent"` или approval создан агентом в рамках turn — тот же пользователь-инициатор не может разрешить, если он не admin/owner: 403 `self_approval_denied`. Точнее: **approverId === turn.userId && approval.source === "agent" → 403**; для ручных запросов пользователя (source !== "agent") создатель может разрешить (как сейчас).
   - Роль/права: разрешать может (а) создатель хода (если source !== agent), (б) владелец/админ tenant, (в) пользователь сcapability `approval.resolve.any`. Остальные → 403 `capability_denied`.
2. Audit `approval.resolved` уже может быть — дополнить `meta:{resolverRole}` (не ломать существующий формат: только добавить ключ).
3. Capability `approval.resolve.any` добавить в `secretary-core` рядом с существующими; использовать в проверке.
4. Тесты: self-approve → 403; другой участник комнаты → 403; создатель хода (ручной запрос) → 200; admin → 200; capability holder → 200; audit содержит resolverRole.

**Запрещено:** удалять/менять существующие проверки; разрешать агенту авто-резолв.

---

## G5-15 — Exec allowlist + «строгая побеждает» + explain (5 SP)

**Разрешено менять:** `apps/api/src/routes/app/policy.ts`, `packages/secretary-core/src/index.ts` (типы), `packages/secretary-data/src/store.ts` (схема policy-set уже есть — расширить JSON), `apps/api/src/app/exec-policy/*` (найти реализацию оценки). **Создать:** `apps/api/src/exec-policy-strict.test.ts`.

**Контракт:**
1. В существующем формате exec-policy (найти тип set в `policy.ts` / `secretary-core`): поддержать `allow` (массив строк-префиксов команд, например `"git status"`), `ask: "always"|"on-miss"`.
2. Семантика оценки: `allow`-совпадение по префиксу команды (нормализовать пробелы; сравнение по началу строки + граница слова/конец) → `allow`; `ask:"always"` → `ask` всегда; `ask:"on-miss"` → `ask`, если не в allow; конфликт правил разных источников (глобальный/скилл/сессия) — побеждает более строгий: `deny > ask > allow`.
3. `GET /policy/explain?sessionId=&tool=&command=` → `{ok:true, decision:"allow"|"ask"|"deny", reasons:[{rule, source, effect}], hints:[]}`; не раскрывает секреты; при отсутствии sessionId — 400.
4. UI: ссылка «Почему?» в существующем отказе/approval (в `screens/action-center.ts` или где отображается approval; найти и добавить рядом), вызывает explain и показывает reasons.
5. Audit не требуется для чтения.

**Тесты `apps/api/src/exec-policy-strict.test.ts`:**
- `it("allows commands in allowlist")`
- `it("asks when not in allowlist and ask=on-miss")`
- `it("always asks when ask=always")`
- `it("stricter policy wins on conflict")`
- `it("explain returns reasons without secrets")`

**Запрещено:** менять существующий `execPolicyCommandHash`, менять коды ошибок, вводить новые типы правил кроме `allow`/`ask`.

---

## G5-16 — Pairing-коды с TTL и двухшаговое подключение (4 SP)

**Разрешено менять:** `apps/api/src/routes/app/devices.ts`, `packages/secretary-data/src/store.ts`, `apps/secretary/src/events/*`, `apps/secretary/src/screens/*` (экран устройств/настроек). **Создать:** `apps/api/src/device-pairing.test.ts`.

**Контракт (D11):**
1. DDL: `device_pair_codes(id TEXT PRIMARY KEY, tenant_id TEXT, user_id TEXT, device_id TEXT, code_hash TEXT NOT NULL, expires_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', approved_at TEXT, created_at TEXT NOT NULL)`.
2. `POST /devices/pair/start` (auth) → `{ok:true, code:"123456", expiresAt}`; код — 6 цифр (`crypto.randomInt(0, 1000000)` padded), хранить sha256(code), TTL 10 мин; на пользователя одновременно не более 3 активных кодов (иначе 429 `pair_rate_limited`).
3. `POST /devices/pair/confirm` (auth владельца) body `{code, deviceId?, deviceName?, decision:"approve"|"deny"}` → approve: создать device (через существующий `store.createDevice`/`POST /devices` логику), код `used`, audit `device.paired`; deny: код `denied`, audit; неверный код/истёк → 400/404 `pair_code_invalid`; попытка >5 неудач за 60 сек → 429.
4. `GET /devices/pair/pending` — список pending-кодов (без хэша) для текущего пользователя.
5. UI: на экране «Устройства» — «Подключить устройство»: создаёт код, показывает с таймером; список ожидающих; кнопки «Подтвердить»/«Отклонить» (окно 45 сек — при истечении кнопка дизейблится по таймеру на клиенте; серверная логика — TTL кода).
6. Незнакомцы в каналах: не реализовывать в этой задаче (отдельно не требуется) — убрать из объёма; pairing только для устройств.

**Тесты `apps/api/src/device-pairing.test.ts`:**
- `it("starts a pairing code")`
- `it("confirms and creates a device")`
- `it("rejects expired code")`
- `it("rejects already used code")`
- `it("rate-limits repeated failures")`
- `it("denies pairing and records audit")`
- `it("is tenant-scoped")`

**Запрещено:** хранить код в открытом виде, менять существующий `POST /devices` semantics, добавлять новые роли.

---

## G5-17 — Threat model и exposure runbook (2 SP)

**Разрешено менять/создать:** `docs/security/THREAT-MODEL.md`, `docs/security/EXPOSURE-RUNBOOK.md`, ссылка в `README.md` (1 абзац) и `docs/IMPLEMENTATION-BACKLOG.md` (1 строка).
**Контракт:** THREAT-MODEL: активы (SQLite, секреты vault, Telegram-бот, PWA/API, воркеры, sandbox, память, артефакты), акторы (владелец, участник, анонимный пользователь публичной ссылки, внешний веб-контент, плагин/скилл), границы доверия, 10+ угроз с mitigations и ссылками на код. RUNBOOK: чек-лист перед публичным хостом (порты, TLS/reverse-proxy, auth token, sandbox enforce, `GRIHA_SANDBOX_ALLOW_HOST` выключен, retention, бэкапы, ключи). Без кода, без секретов.
**Приёмка:** ревью владельца.

---

## G5-18 — `griha doctor` CLI (4 SP)

**Разрешено менять:** `package.json` (script `doctor`), `scripts/` (новый файл). **Создать:** `scripts/doctor.ts`, `scripts/doctor.test.mjs` (или `.ts`, по конвенции `test:scripts`).

**Контракт:**
1. `npm run doctor` (и `npm run doctor -- --json`): проверки:
   - node version ≥ из `package.json.engines` (если есть);
   - наличие/читаемость файлов БД из `GRIHA_*` env или дефолтных путей (найти в `apps/api/src/environment.ts`/конфиге; не хардкодить новые пути — взять константы, если экспортируются; иначе прочитать `deploy/griha-ai.env.example` и перечислить ключи явно в ТЗ коду — **проверить**);
   - схема БД: открыть store, проверить наличие таблиц `memory_items, automations, approvals, audit` (названия — по store.ts); при ошибке — FAIL;
   - sandbox mode: `enforce`/`shadow` по env;
   - порты: проверить занятость порта API (взять из env/дефолта);
   - права на каталог данных (write-test).
2. Вывод: `OK/WARN/FAIL` + short message; exit 1 если есть FAIL; `--json` печатает массив `{check, status, message}`.
3. Секреты маскируются (никогда не печатать значения env с `KEY|SECRET|TOKEN|PASSWORD`).
4. Тесты: unit-проверки с fake env/fs; smoke на временной БД.

**Запрещено:** выполнять миграции/исправлять автоматически (doctor только читает); добавлять зависимости.
