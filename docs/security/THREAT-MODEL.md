# Threat model Griha AI (G5-17)

## Assets
- `secretary.sqlite` (пользователи, чаты, сообщения, память, автоматизации, approvals, audit hash-chain).
- Секреты vault: `GRIHA_MASTER_KEY`, provider keys, connector tokens, `app_secrets` (шифруются `packages/secretary-data/src/store.ts`, `apps/api/src/app/secrets`).
- Telegram-бот и исходящие уведомления (`apps/api/src/app/notifications`, `apps/agent/src/services/telegram`).
- PWA и HTTP API (`apps/secretary`, `apps/api/src/routes`).
- Воркеры/очереди/субагенты (`apps/api/src/app/turns/worker.ts`, `packages/core`).
- Sandbox-исполнение навыков (`apps/api/src/app/cli-skills/sandbox-probe.ts`, `packages/runtime`).
- Память пользователя и знания (`memory_items`, `knowledge_documents`, FTS-таблицы).
- Артефакты и вложения (`attachments`, `artifacts`, `apps/api/src/routes/app/attachments.ts`).
- Публичные ссылки/снимки (в V5: `apps/api/src/routes/share.ts`; приглашения `invites`).

## Actors
- Владелец/админ тенанта — полные права управления, но ограничен capability-проверками.
- Участник комнаты (member/employee/viewer) — доступ только к своим чатам/комнатам и памяти.
- Анонимный пользователь публичной ссылки — только read-only снимок по токену, без auth.
- Внешний веб-контент/документы — недоверенные данные, оборачиваются `wrapExternalContent`/`sanitizeForAgent`.
- Плагин/скилл/CLI-приложение — потенциально недоверенный код, запускается в sandbox или через approval.

## Trust boundaries
1. Browser/PWA ↔ API: cookie-сессии (`griha_app_session`), CSRF/Origin проверки, scope-limited device sessions.
2. API ↔ SQLite: tenant/user-фильтры в каждом запросе стора; миграции только аддитивные (`ensureColumn`, `IF NOT EXISTS`).
3. API ↔ модель/провайдер: системный промпт + tool policy; внешние данные не становятся инструкциями; `env:` secretRef запрещён модели (D5).
4. API ↔ sandbox/хост: `enforce` по умолчанию, `shadow` только с `GRIHA_SANDBOX_ALLOW_HOST=1`.
5. API ↔ внешние интеграции: allowlist хостов, SSRF/boundary guard, подписанные webhook-события.
6. Публичные ресурсы (`/s/<token>`) ↔ приватные данные: отдельный роут без auth middleware, только выбранные сообщения, `noindex`, `no-store`, TTL/revoke.

## Threats and mitigations
1. **Межтенантный доступ к чатам/памяти/файлам.** Все выборки и мутации проверяют `tenantId`/`userId` и доступ к разговору (`assertRoomAccess`, `getRoomAccess`, `canAccessConversation`, `grantPermission`). Тесты: `memory-restore.test.ts`, `device-pairing.test.ts`, `audit-verify-tenant-scope.test.ts`.
2. **Утечка секретов в промпт/логи/UI.** `captureSecretsInText`/`redactSecretTokens`, `looksLikeSecretText`, `sanitizeForAgent`, маскирование env с `KEY|SECRET|TOKEN|PASSWORD` в doctor; `env:` secretRef запрещён модели (`packages/skills/src/http-client-skill-doc.test.ts`).
3. **Prompt injection из внешнего контента/памяти.** `wrapExternalContent`, `BoundaryGuard`, `scanForInjection`; непроверенная групповая память не попадает в инструкции и recall по умолчанию (`memory-trust.test.ts`).
4. **Self-approval / обход approvals агентом.** `approval-authority.test.ts`: агентский запрос нельзя одобрить самому (кроме admin/owner), чужие участники получают 403, audit содержит `resolverRole`; модель не имеет `skill_approve`/`skill_reject` (D7).
5. **Опасные shell-команды и обход exec-policy.** Strict allow/ask + `deny > ask > allow`, analyzer, `execPolicyCommandHash`; explain без секретов (`exec-policy-strict.test.ts`).
6. **Побег из sandbox / запуск на хосте.** `enforce` отказывает без backend, `shadow` требует `ALLOW_HOST=1`; audit sandbox probe (`sandbox-probe-cache.test.ts`, `docs/SECURITY.md`).
7. **Подмена/повтор webhook автоматизаций.** HMAC `x-griha-signature` + timestamp + event replay table (`automation-*` tests, `verifyAutomationWebhook`).
8. **Неавторизованная доставка автоматизаций в чужой чат.** Проверка tenant и доступа к целевому чату, `automation_delivery_forbidden`, takeover-cancel (`automation-delivery.test.ts`, `automation-takeover.test.ts`).
9. **Подбор pairing-кода устройства.** 6 цифр, TTL 10 мин, sha256-хэш, одноразовость, лимит 3 активных, rate-limit 5 неудач/60с, audit (`device-pairing.test.ts`).
10. **Tampering audit log.** Глобальная SHA-256 hash-chain, anchor/head в `schema_meta`, retention-trim с anchor, fail-closed на legacy без `GRIHA_AUDIT_ALLOW_LEGACY=1` (`docs/SECURITY.md`, `audit-verify-tenant-scope.test.ts`).
11. **Утечка публичного share-снимка.** Токен 32 hex, TTL 7 дней, revoke, только сообщения до cutoff, `noindex`, CSP `default-src 'none'`, `Cache-Control: no-store` (`chat-snapshot.test.ts`).
12. **Права в комнатах: viewer/employee/чужой участник.** `assertRoomAction`, `resolveEffectiveRoomRole`, capability-проверки; полный доступ (`permission_mode=full`) запрещён в комнатах и не-admin (`permission-modes.test.ts`).
13. **Утечка через ephemeral/temporary чат.** `ephemeral=1`, TTL 24ч, запрет памяти/автоматизаций/субагентов, job очистки (`temporary-fork.test.ts`).
14. **Подделка/повтор push approval-токена.** Токен привязан к approval/user/tenant, TTL 15 мин, single-use nonce (`approval-action-d21.test.ts`, `approval-push.test.ts`).
15. **DoS/злоупотребление LLM-бюджетом и RPM.** Атомарные RPM-слоты, дневные лимиты, budgets, `checkLimitsWithSlot` (`provider-rpm-atomic.test.ts`).
