# F-11. `/ready` всегда возвращает `storage: true` и не проверяет БД/worker/provider

**Severity:** Medium  
**Статус:** open  
**Компоненты:** `apps/api/src/index.ts`, `apps/api/src/app/index.ts`, `apps/api/src/app/config.ts`, `deploy/update-safe.sh`.

## 1. Проблема
`GET /ready` сейчас:
```ts
const cfg = loadConfig();
const checks = { config: Boolean(cfg), storage: true, time: ... };
return c.json({ ok: checks.config, status: checks.config ? "ready" : "degraded", ... });
```
- `storage: true` жёстко;
- не проверяется открытие/целостность `secretary.sqlite`, миграции, доступность voiceDir, master key, worker loop, provider;
- при `GRIHA_SECRETARY_PWA=1` и сломанной БД/worker `/ready` всё равно 200 `ready`.

Последствия: оркестратор/Caddy/update-safe.sh считают сервис готовым при нерабочем функционале; smoke-тест обновления ложно проходит.

## 2. Причина
Readiness реализован как простая проверка конфига до появления secretary runtime/PWA; после добавления компонентов не обновлён.

## 3. План исправления

### Шаг 1. Централизованный readiness
В `createApp` известен `secretaryRuntime` (store, worker, config, providers, widgetRepo). Передать его в `/ready` (или метод `getReadiness()`).
Проверки:
```ts
interface ReadinessCheck { ok: boolean; critical: boolean; detail?: string; }
checks: {
  config: cfg ? ok : fail;
  masterKey: secretaryConfig.masterKey.length === 32;
  database: sqlite quick_check + SELECT 1 + schema_migrations count;
  storageWritable: fs.access(configDir/voiceDir, W_OK) / temp write;
  worker: config.autoStartWorker ? worker.isRunning() : true (or warn);
  provider: user/provider configured? (может быть не critical - сервис работает без провайдера, но чат не ответит);
  widgets: widgets.sqlite integrity;
  voice: voiceDir writable;
  disk: free space > threshold (например 100MB);
}
```
- Критичные: config, masterKey, database, storageWritable.
- Некритичные (degraded): provider not configured, worker off, voice STT unavailable.
- Ответ: 200 `ready` если все critical ok и нет critical warnings; 503 `degraded` если critical fail; всегда JSON `{ok,status,version,checks,details?}`.
- Не раскрывать секреты/абсолютные пути на публичном endpoint; `/ready` закрыть loopback/мониторингом или отдавать только статусы (`db: "ok"/"fail"`).

### Шаг 2. Store/worker health
Добавить в `SecretaryStore`:
- `healthCheck(): { ok, quickCheck?, error? }` (`PRAGMA quick_check`, `SELECT COUNT(*) FROM schema_migrations`).
- `worker` метод `isRunning()` / `lastTickAt`; `TurnWorker` обновляет `lastTickAt` и `started`.
- `ProviderService.hasRuntime(user)` / `providerConfigured` (без сетевого вызова).
Добавить в `createSecretaryRuntime` экспорт `getReadiness()`.

### Шаг 3. `/ready` без PWA
Если `GRIHA_SECRETARY_PWA != 1`, проверять только config/telegram/storage как раньше (сохранить совместимость), но `storage` проверять реально (configDir writable). Не ломать существующий health.

### Шаг 4. Update-safe/мониторинг
- `deploy/update-safe.sh` ждёт `/ready` с проверкой `ok:true` и `status:ready`, а не только HTTP 200.
- Внешний мониторинг: `/health` liveness, `/ready` readiness; алерты на 503 > 60s.
- В `docs/RUNBOOK.md` описать проверки и ложные срабатывания.

## 4. Тестирование
- Unit `getReadiness`: все ok -> ready; закрытая/битая БД -> 503 + db fail; voiceDir not writable -> 503; worker off при autoStartWorker -> degraded/fail; provider не настроен -> degraded, не критично.
- Integration:
  - `GET /ready` при нормальном app -> 200, `checks.database.ok`.
  - удалить/поломать secretary.sqlite (или chmod) -> 503.
  - `GRIHA_SECRETARY_PWA != 1` -> прежний формат/200.
  - `update-safe.sh` не запускает commit-шаг при `ready=false`.
- Security: `/ready` не содержит token/apiKey/paths (или закрыт).
- Регрессия: `/health` всегда 200 при живом процессе.

## 5. Усовершенствование
- `/metrics` (Prometheus/JSON): readiness, DB size, queue depth, last worker tick, provider errors.
- Health checks для внешних зависимостей (Telegram getMe, DeepSeek /models) отдельно неблокирующие/кэшированные, не в liveness.
- JSON structured logs с `requestId`/`turnId`.
- `/api/app/meta` может показывать feature flags/worker status, но не секреты.

## 6. Критерии приёмки
- [ ] `/ready` реально проверяет БД/storage/masterKey/worker/provider.
- [ ] При критичном сбое - 503 и понятный `checks`.
- [ ] Нет утечки секретов/чувствительных путей.
- [ ] update-safe и мониторинг используют `/ready.ok`.
