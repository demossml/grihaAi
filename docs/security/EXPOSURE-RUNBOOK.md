# Exposure runbook: чек-лист перед публичным хостом (G5-17)

1. **Порты:** наружу открыт только reverse proxy (443/80); API (`8787`), PWA dev-server, SQLite-файлы и рабочие каталоги не слушают `0.0.0.0` и закрыты firewall.
2. **TLS/reverse proxy:** HTTPS обязателен, HSTS, корректный `X-Forwarded-*` только от доверенного proxy; `GRIHA_TRUST_PROXY=1` включать только при реальном proxy.
3. **Auth token / секреты:** `GRIHA_MASTER_KEY` ≥32 байт в защищённом env/secret store, не в git; `GRIHA_APP_URL` совпадает с внешним URL; cookie `Secure`, `HttpOnly`, `SameSite=Lax`.
4. **Telegram:** webhook/бот-токен только через секреты; `GRIHA_MINI_OWNER_IDS` ограничен владельцами; нет dev-входа в production.
5. **PWA vs DEV:** `GRIHA_SECRETARY_PWA=1` и `GRIHA_SECRETARY_DEV=1` взаимоисключающие; devMode в production запрещён (`resolveSecretaryConfig`).
6. **Sandbox:** `GRIHA_SKILL_SANDBOX=enforce`; `GRIHA_SANDBOX_ALLOW_HOST` выключен; `node scripts/check-sandbox.mjs` → `status: ok`/`bwrap` установлен; образ `Containerfile` с `bubblewrap`.
7. **Boundary:** `GRIHA_BOUNDARY_MODE` не `warn` для production; `npm run security:scan` без fail; список allowlist хостов минимальный.
8. **Retention/бэкапы:** заданы `GRIHA_RETENTION_*_DAYS`; бэкап `GRISH_AI_HOME/secretary.sqlite` шифруется/ограничен правами; проверено восстановление (`scripts/restore-drill.ts`).
9. **Ключи:** ротация `GRIHA_MASTER_KEY` через `scripts/rotate-master-key.ts` (инвалидирует pending approvals/push-токены — см. `docs/SECURITY.md`).
10. **Monitoring/audit:** `/ready` и `/health` отвечают; audit hash-chain verify (`GET /api/app/security/audit/verify`) `ok:true`; журнал ошибок без секретов; rate-limits включены.
11. **Внешние ссылки/skill:** `env:` secretRef модели запрещён; включены только проверенные skills/plugins; `griha doctor` без FAIL.
12. **Перед выкладкой:** `npm run build && npm run typecheck && npm run lint && npm run test:coverage && npm run test:e2e && npm run security:scan`.
