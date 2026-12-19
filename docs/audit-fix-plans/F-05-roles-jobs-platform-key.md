# F-05. Роль member может запускать jobs/subagent; глобальный ключ DeepSeek для любого пользователя

**Severity:** Medium (при появлении member-аккаунтов - High: расход общего ключа/abuse)  
**Статус:** open  
**Компоненты:** `packages/secretary-core/src/index.ts`, `apps/api/src/app/providers/service.ts`, `apps/api/src/routes/app/jobs.ts`, `apps/api/src/app/turns/worker.ts`.

## 1. Проблема
1. `ROLE_CAPABILITIES.member` содержит `"jobs"`, а маршруты `/api/app/jobs/*` требуют только capability `jobs`. Member может:
   - `GET /api/app/jobs` - видеть свои jobs;
   - `POST /api/app/jobs` с `kind:"subagent"` и произвольным prompt;
   - `POST /api/app/jobs/:id/cancel`.
2. `ProviderService.getRuntime(user)` при отсутствии личного провайдера падает на `process.env.DEEPSEEK_API_KEY` **для любого пользователя**. Т.е. member без своего ключа выполняет subagent за счёт платформенного DeepSeek-ключа.
3. `executeJob("subagent")` не проверяет permission mode/capability/approval и не ограничивает длину/частоту prompt.

В текущем одно-владельческом сценарии pairing выдаёт сессию только owner, поэтому эксплуатация ограничена, но модель ролей и env-ключ уже создают риск для multi-user/remote.

## 2. Доказательство
Воспроизведено 2026-12-19: member-сессия (`store.createUser({role:"member"})` + `createSession`) ->
`GET /api/app/jobs` **200**, `POST /api/app/jobs {"kind":"noop"}` **200**.
`ProviderService.getRuntime` код:
```ts
const envKey = process.env.DEEPSEEK_API_KEY?.trim();
if (envKey) return { config: deepseek(...), apiKey: envKey };
```
`ROLE_CAPABILITIES.member = [..., "jobs"]`.

## 3. План исправления

### Шаг 1. Разделить capabilities jobs
В `@griha/secretary-core`:
- `jobs.read` - просмотр своих jobs (member/admin/owner);
- `jobs.write` - создание noop/digest/reminder_dispatch (member+);
- `jobs.subagent` - только admin/owner (или пользователь с собственным провайдером? решить);
- `jobs.cancel` - только свои (route уже проверяет userId) + capability.
Обновить `ROLE_CAPABILITIES`:
- member: `jobs.read`, `jobs.write` (без `subagent`), `memory.read`, etc.
- admin/owner: все jobs.
В `permissions.ts` уточнить правила:
- `GET /jobs` -> `jobs.read`;
- `POST /jobs` -> `jobs.write`, а если body.kind==="subagent" -> дополнительно `jobs.subagent`.
Проще: проверку kind сделать в route через `hasCapability(user.role,"jobs.subagent")`.

### Шаг 2. Ограничить subagent
В `routes/app/jobs.ts`:
```ts
if (parsed.data.kind === "subagent" && !hasCapability(user.role, "jobs.subagent")) {
  throw new AppError(403, "capability_denied");
}
```
Дополнительно:
- prompt max length (например 4000);
- лимит активных subagent jobs на пользователя (1-2);
- `availableAt`/parentJobId проверять (уже есть parent).
- subagent использует `role:"fast"` и `maxTokens` лимит; AbortSignal/timeout.

### Шаг 3. Политика env-ключа
`ProviderService.getRuntime(user)`:
- env `DEEPSEEK_API_KEY` использовать только для owner/admin (проверять `user.role === "owner" || user.role === "admin"`), либо только если `GRIHA_SHARED_PROVIDER=1` явно разрешает shared key;
- для member без личного провайдера -> `null`/ошибка `provider_not_configured` (как сейчас при отсутствии).
- В `ProviderService.create`/`createUser` убедиться, что member не может управлять чужими провайдерами (уже tenant/user фильтр).
- Логировать/аудитить использование env-ключа (`provider.env.shared`) без самого ключа.

### Шаг 4. Subagent permissions/approval
- subagent не получает tools, кроме явно разрешённых (сейчас prompt-only LLM);
- если в будущем tools: проверять `toolApprovalDecision` и capabilities;
- не давать subagent доступ к env-секретам/файлам;
- лимиты токенов/стоимости на job (usage запись).

### Шаг 5. UI
PWA: кнопка/форма subagent скрывать или disabled для member без `jobs.subagent`; показывать понятную ошибку 403.

## 4. Тестирование
- Unit: `hasCapability("member","jobs.subagent") === false`; `hasCapability("owner",...) === true`.
- Integration:
  - member `POST /jobs {kind:"subagent"}` -> 403 `capability_denied`;
  - member `POST /jobs {kind:"digest"}` -> 200 (если разрешено) / или 403 по политике;
  - member без своего провайдера -> subagent/чат не использует env-ключ (`provider_not_configured`);
  - owner/admin -> subagent работает с mock/env.
- Лимиты: >N активных subagent -> 429/409.
- Регрессия: owner PWA jobs screen работает.

## 5. Усовершенствование
- Роли/тарифы: `tenant.settings` для shared key, per-user provider.
- Квоты: job count, tokens, cost; отображение usage в Settings.
- Audit: `job.create` с `kind`, `subagent` отдельно; `provider.env.used`.
- Отдельный `jobs.subagent` флаг в PWA settings для owner.
- Если subagent должен быть доступен member - только с его собственным provider config (не shared env).

## 6. Критерии приёмки
- [ ] Member не может создавать subagent и не использует платформенный DeepSeek-ключ.
- [ ] Env-ключ доступен только owner/admin или при явном shared-флаге.
- [ ] Лимиты/аудит subagent добавлены.
- [ ] Все тесты ролей зелёные.
